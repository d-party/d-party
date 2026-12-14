#!/bin/sh
# dump.sh が作業ディレクトリに書いた dump を、保存先へ送る。rclone の公式イメージで動かす。
#
#   読む: BACKUP_WORK_DIR BACKUP_S3_* S3_ACCESS_KEY_ID S3_SECRET_ACCESS_KEY
#   書く: <bucket>/<prefix>/<dump のファイル名>
#
# 中身の破損は rclone が送るときに MD5 で確かめる。ここでは、送った後に相手先にあることと
# サイズを確かめる。
# shellcheck source=/dev/null
. "$(dirname "$0")/lib.sh"

use_rclone

file=$(work_dump)
name=$(basename "$file")
is_dump_name "$name" || die "dump のファイル名の形ではない: $name"
size=$(size_of "$file")

log "upload: $name ($size bytes) → $REMOTE"
rclone copyto --verbose --stats-one-line "$file" "$REMOTE/$name"

sent=$(remote_size "$name")
[ -n "$sent" ] || die "送った $name が保存先に無い"
[ "$sent" = "$size" ] || die "保存先の $name のサイズが違う（手元 $size · 保存先 $sent）"

log "uploaded: $name"
