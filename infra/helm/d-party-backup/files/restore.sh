#!/bin/sh
# fetch.sh が作業ディレクトリに置いた dump を、RESTORE_DATABASE の DB へ pg_restore する。
# postgres のイメージで動かす。
#
#   読む: PGHOST PGPORT POSTGRES_USER POSTGRES_PASSWORD POSTGRES_DB BACKUP_WORK_DIR
#         RESTORE_DATABASE  戻す先の DB。無ければ作る
#
# 上書きはしない。戻す先にテーブルなどが 1 つでもあれば止める（空の DB か、まだ無い名前を指す）。
# 途中で失敗しても DB に半端な状態を残さないよう、1 つのトランザクションで戻す。
# 戻した後に統計を取り直し（dump には入らない）、テーブルごとの行数を出す。
# shellcheck source=/dev/null
. "$(dirname "$0")/lib.sh"

use_postgres
require RESTORE_DATABASE

file=$(work_dump)
pg_restore --list "$file" >/dev/null
wait_postgres

exists=$(psql_q --dbname=postgres --set db="$RESTORE_DATABASE" <<'SQL'
SELECT count(*) FROM pg_database WHERE datname = :'db';
SQL
)
if [ "$exists" = 0 ]; then
  log "createdb: $RESTORE_DATABASE"
  createdb --no-password --owner="$POSTGRES_USER" "$RESTORE_DATABASE"
else
  objects=$(psql_q --dbname="$RESTORE_DATABASE" <<'SQL'
SELECT count(*)
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%';
SQL
)
  [ "$objects" = 0 ] ||
    die "$RESTORE_DATABASE は空ではない（テーブルなど $objects 個）。上書きしないので、空の DB か、まだ無い名前を指す"
fi

log "pg_restore: $(basename "$file") → $RESTORE_DATABASE"
pg_restore --no-password --dbname="$RESTORE_DATABASE" --no-owner --role="$POSTGRES_USER" \
  --exit-on-error --single-transaction "$file"
vacuumdb --no-password --quiet --analyze-only --dbname="$RESTORE_DATABASE"

log "rows（テーブルごとの行数）:"
psql_q --dbname="$RESTORE_DATABASE" --field-separator=' ' <<'SQL'
SELECT format('%s.%s', table_schema, table_name),
       (xpath('/row/n/text()',
              query_to_xml(format('SELECT count(*) AS n FROM %I.%I', table_schema, table_name), false, true, '')))[1]
FROM information_schema.tables
WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog', 'information_schema')
ORDER BY 1;
SQL

log "restored: $(basename "$file") → $RESTORE_DATABASE"
