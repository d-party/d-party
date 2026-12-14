#!/bin/sh
# 保存先から dump を 1 つ取り出して復号し、作業ディレクトリへ置く。rclone の公式イメージで動かす。
# 続けて restore.sh が、この dump を DB へ戻す（pg_restore は postgres のイメージにしか無いので
# 2 つに分けている。バックアップの dump.sh → upload.sh の逆）。
#
#   読む: BACKUP_WORK_DIR BACKUP_S3_* S3_ACCESS_KEY_ID S3_SECRET_ACCESS_KEY BACKUP_CRYPT_PASSWORD
#         POSTGRES_DB（latest で探す dump の DB 名）
#         BACKUP_RESTORE_FILE  latest（既定。POSTGRES_DB の最新の dump）か、ファイル名
#                              （例 d_party-20261213T193000Z.dump。保存先の .bin は付けない）
#   書く: $BACKUP_WORK_DIR/<ファイル名>
#
# 復号するときに crypt が中身の改ざん・破損を確かめる（壊れていれば失敗する）。
# shellcheck source=/dev/null
. "$(dirname "$0")/lib.sh"

use_rclone
require POSTGRES_DB BACKUP_WORK_DIR

want=${BACKUP_RESTORE_FILE:-latest}
if [ "$want" = latest ]; then
  # ファイル名の日時は桁が固定なので、名前の順が日時の順になる。
  listing=$(rclone lsf --files-only "enc:")
  name=$(printf '%s\n' "$listing" | grep -E "^$POSTGRES_DB-[0-9]{8}T[0-9]{6}Z\.dump\$" | sort | tail -n 1 || true)
  [ -n "$name" ] || die "保存先（$RCLONE_CONFIG_ENC_REMOTE）に $POSTGRES_DB の dump が無い"
else
  name=$want
  is_dump_name "$name" || die "BACKUP_RESTORE_FILE が dump のファイル名の形ではない: $name"
fi

size=$(remote_size "$name")
[ -n "$size" ] || die "保存先（$RCLONE_CONFIG_ENC_REMOTE）に $name が無い"

clear_work
log "fetch: $name ($size bytes) ← $RCLONE_CONFIG_ENC_REMOTE（crypt）"
rclone copyto --verbose --stats-one-line "enc:$name" "$BACKUP_WORK_DIR/$name"

got=$(size_of "$BACKUP_WORK_DIR/$name")
[ "$got" = "$size" ] || die "取り出した $name のサイズが違う（保存先 $size · 手元 $got）"

log "fetched: $name"
