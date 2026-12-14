#!/usr/bin/env bash
# バックアップから戻せることを確かめる。Backup / CI と gates.sh（backup）から呼ぶ。
#
#   infra/scripts/backup-restore-test.sh
#
# compose の backup profile（本番の CronJob と同じスクリプト · 同じ uid）で、
#   テスト用の DB を migrate して行を入れる → dump → rustfs へ → 取り出して別の DB へ戻す
# の順に回し、元の DB と戻した DB の全テーブルの行数（と中身のハッシュ · シーケンス · スキーマ）を比べる。
# dump は暗号化しないので、管理画面のセッション（django_session）の中身だけは入らないこと、
# 空でない DB へは戻さないこと（上書きの拒否）も確かめる。
#
# 開発用の DB（d_party）と rustfs の既定の置き場には触れない。テスト用の DB と、rustfs に作る
# テスト用の prefix は最後に消す。このスクリプトが起動した postgres · rustfs は最後に止める。
# migrate に backend のイメージ（compose の django）を使うので、先にビルドする（キャッシュが効く）。
#
# shellcheck disable=SC2016
# コンテナの中の sh に渡す文字列（$POSTGRES_USER など）は、ここで展開させない。
set -euo pipefail

root=$(cd "$(dirname "$0")/../.." && pwd)
cd "$root"

src_db=d_party_backup_test
dst_db=d_party_backup_test_restore
prefix="test/backup-restore-$(date -u +%Y%m%dT%H%M%SZ)-$$"
compose=(docker compose --profile backup)

step() { printf '\n== %s\n' "$*"; }
fail() {
  printf '\nFAIL: %s\n' "$*" >&2
  exit 1
}

# postgres のコンテナの中の psql（ソケット接続）。
psql_() {
  "${compose[@]}" exec -T postgres sh -c \
    'exec psql --no-psqlrc --quiet --tuples-only --no-align --set ON_ERROR_STOP=1 --username "$POSTGRES_USER" "$@"' \
    psql "$@"
}

# rclone のコンテナで、lib.sh が組む remote（store:）を使って rclone を回す。
rclone_() {
  "${compose[@]}" run --rm --no-deps -T -e BACKUP_S3_PREFIX="$prefix" --entrypoint sh backup-init \
    -c '. /backup/lib.sh && use_rclone && rclone "$@"' rclone "$@"
}

running() { [ -n "$("${compose[@]}" ps --quiet --status running "$1")" ]; }

started=()
for service in postgres rustfs; do
  running "$service" || started+=("$service")
done

cleanup() {
  local rc=$?
  set +e
  step "後片付け"
  psql_ --dbname=postgres \
    --command="DROP DATABASE IF EXISTS $src_db WITH (FORCE)" \
    --command="DROP DATABASE IF EXISTS $dst_db WITH (FORCE)"
  rclone_ purge "store:d-party-backup/$prefix" 2>/dev/null
  if [ "${#started[@]}" -gt 0 ]; then
    "${compose[@]}" stop "${started[@]}"
  fi
  exit "$rc"
}
trap cleanup EXIT

step "起動（postgres · rustfs）と、migrate に使う backend のイメージ"
"${compose[@]}" up --detach --wait postgres rustfs
"${compose[@]}" build django

step "テスト用の DB（$src_db）を作り、migrate して行を入れる"
psql_ --dbname=postgres \
  --command="DROP DATABASE IF EXISTS $src_db WITH (FORCE)" \
  --command="DROP DATABASE IF EXISTS $dst_db WITH (FORCE)" \
  --command="CREATE DATABASE $src_db"
"${compose[@]}" run --rm --no-deps -T \
  -e POSTGRES_DB="$src_db" \
  -e DJANGO_SUPERUSER_USERNAME=backup-test \
  -e DJANGO_SUPERUSER_EMAIL=backup-test@example.com \
  -e DJANGO_SUPERUSER_PASSWORD=backup-test-password \
  django sh -c 'python manage.py migrate --noinput && python manage.py createsuperuser --noinput'
# アプリのテーブルの形に依存しないよう、型の違う列を持つテスト用のテーブルを足す。
psql_ --dbname="$src_db" <<'SQL'
CREATE TABLE backup_test (
  id bigserial PRIMARY KEY,
  body text,
  meta jsonb,
  data bytea,
  at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO backup_test (body, meta, data)
SELECT format(E'ルーム %s\n改行と\tタブと ''引用符''', i),
       jsonb_build_object('i', i, 'emoji', '🎉', 'nested', jsonb_build_array(i, NULL, true)),
       decode(md5(i::text), 'hex')
FROM generate_series(1, 2000) AS i;
INSERT INTO backup_test (body, meta, data) VALUES (NULL, NULL, NULL), ('', '{}', '\x');
-- dump に入れない行（管理画面のセッション）。
INSERT INTO django_session (session_key, session_data, expire_date)
VALUES ('backup-test-session', 'backup-test', now() + interval '1 day');
SQL

step "バックアップ（backup-init → backup-dump → backup-upload）"
"${compose[@]}" run --rm --no-deps -T backup-init
"${compose[@]}" run --rm --no-deps -T -e POSTGRES_DB="$src_db" backup-dump
"${compose[@]}" run --rm --no-deps -T -e BACKUP_S3_PREFIX="$prefix" backup-upload

step "保存先に dump が置かれていること"
mapfile -t names < <(rclone_ lsf --files-only "store:d-party-backup/$prefix")
[ "${#names[@]}" -eq 1 ] || fail "テスト用の prefix に dump が 1 つではない: ${names[*]:-なし}"
name=${names[0]}
[[ $name =~ ^${src_db}-[0-9]{8}T[0-9]{6}Z\.dump$ ]] || fail "dump のファイル名の形ではない: $name"
# pg_dump -Fc のファイルは「PGDMP」で始まる（鍵が無くても pg_restore でそのまま読める形）。
magic=$(rclone_ cat --count 5 "store:d-party-backup/$prefix/$name")
[ "$magic" = PGDMP ] || fail "保存先の中身が pg_dump -Fc の形ではない（先頭: $magic）"
echo "$name → $prefix/$name"

step "取り出して（latest）別の DB（$dst_db）へ戻す"
"${compose[@]}" run --rm --no-deps -T -e POSTGRES_DB="$src_db" -e BACKUP_S3_PREFIX="$prefix" \
  -e BACKUP_RESTORE_FILE=latest backup-fetch
"${compose[@]}" run --rm --no-deps -T -e RESTORE_DATABASE="$dst_db" backup-restore

step "元の DB と戻した DB を比べる"
# テーブルごとの行数と、行を文字列にして並べた md5。シーケンスの位置も比べる。
snapshot() {
  psql_ --dbname="$1" <<'SQL'
SELECT format('%s.%s rows=%s md5=%s', table_schema, table_name,
  (xpath('/row/n/text()', query_to_xml(format(
    'SELECT count(*) AS n FROM %I.%I', table_schema, table_name), false, true, '')))[1],
  (xpath('/row/h/text()', query_to_xml(format(
    'SELECT md5(coalesce(string_agg(t::text, E''\n'' ORDER BY t::text), '''')) AS h FROM %I.%I t',
    table_schema, table_name), false, true, '')))[1])
FROM information_schema.tables
WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog', 'information_schema')
UNION ALL
SELECT format('%s.%s last_value=%s', schemaname, sequencename, last_value)
FROM pg_sequences
ORDER BY 1;
SQL
}
# スキーマ。psql の \restrict の行は実行ごとに変わる鍵なので外す。
schema() {
  "${compose[@]}" exec -T postgres sh -c 'pg_dump --username "$POSTGRES_USER" --schema-only --no-owner "$1"' \
    pg_dump "$1" | grep -Ev '^\\(un)?restrict '
}
src_snapshot=$(snapshot "$src_db")
dst_snapshot=$(snapshot "$dst_db")
# 管理画面のセッションだけは、テーブルはあるが中身を戻さない（dump.sh が dump に入れない）。
grep -q '^public.django_session rows=1 ' <<<"$src_snapshot" || fail "元の DB にテスト用のセッションが無い"
grep -q '^public.django_session rows=0 ' <<<"$dst_snapshot" || fail "セッションの中身が dump に入っている"
src_snapshot=$(grep -v '^public.django_session ' <<<"$src_snapshot")
dst_snapshot=$(grep -v '^public.django_session ' <<<"$dst_snapshot")
diff <(echo "$src_snapshot") <(echo "$dst_snapshot") || fail "行数か中身かシーケンスが違う"
diff <(schema "$src_db") <(schema "$dst_db") || fail "スキーマが違う"
tables=$(grep -c ' rows=' <<<"$src_snapshot")
rows=$(grep -o ' rows=[0-9]*' <<<"$src_snapshot" | awk -F= '{ n += $2 } END { print n }')
grep -q '^public.backup_test rows=2002 ' <<<"$dst_snapshot" || fail "テスト用の行が戻っていない"
echo "一致: $tables テーブル · $rows 行 · シーケンス · スキーマ（django_session は中身なし）"

step "空でない DB へは戻さないこと（ファイル名で取り出す経路も通す）"
"${compose[@]}" run --rm --no-deps -T -e POSTGRES_DB="$src_db" -e BACKUP_S3_PREFIX="$prefix" \
  -e BACKUP_RESTORE_FILE="$name" backup-fetch
if out=$("${compose[@]}" run --rm --no-deps -T -e RESTORE_DATABASE="$dst_db" backup-restore 2>&1); then
  echo "$out"
  fail "空でない $dst_db へ戻せてしまった"
fi
echo "$out" | grep -v -E '^ (Container|Volume|Network) '
grep -q 'は空ではない' <<<"$out" || fail "上書きの拒否とは別の理由で失敗した"
echo "拒否した（期待どおり）"

printf '\nOK: バックアップ → 戻す → 一致\n'
