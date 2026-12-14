#!/bin/sh
# postgres を pg_dump -Fc で作業ディレクトリへ書き出す。postgres のイメージで動かす
# （サーバーとメジャー版を揃える。chart の postgres.image は本体の chart の postgres.image と同じにする）。
#
#   読む: PGHOST PGPORT POSTGRES_USER POSTGRES_PASSWORD POSTGRES_DB BACKUP_WORK_DIR
#   書く: $BACKUP_WORK_DIR/<POSTGRES_DB>-<UTC の YYYYmmddTHHMMSSZ>.dump
#
# 続けて upload.sh が、この dump を送る。
# shellcheck source=/dev/null
. "$(dirname "$0")/lib.sh"

use_postgres
require BACKUP_WORK_DIR
wait_postgres

name="$POSTGRES_DB-$(date -u +%Y%m%dT%H%M%SZ).dump"
partial="$BACKUP_WORK_DIR/.$name.partial"
clear_work

# dump は暗号化せずに保存先へ置く。管理画面のセッション（django_session の行）は、漏れると有効期限まで
# そのまま管理画面に入れるので、中身を入れない（テーブルの定義は入る。戻した後はログインし直す）。
# 当てはまるテーブルが無くても pg_dump は止まらない。
log "pg_dump: $POSTGRES_DB ($PGHOST:$PGPORT) → $name"
pg_dump --format=custom --no-password --dbname="$POSTGRES_DB" \
  --exclude-table-data=public.django_session --file="$partial"

# 読めることを確かめてから正式な名前にする（書きかけを dump として送らない）。
# --list は目次だけを読むので、全データを展開して捨てる読み方でも確かめる。
entries=$(pg_restore --list "$partial" | grep -cv '^;' || true)
pg_restore --file=/dev/null "$partial"
mv "$partial" "$BACKUP_WORK_DIR/$name"

log "dump: $name ($(size_of "$BACKUP_WORK_DIR/$name") bytes, $entries entries)"
