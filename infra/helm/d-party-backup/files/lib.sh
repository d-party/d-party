# shellcheck shell=sh
# バックアップのスクリプト（infra/helm/d-party-backup/files/）が読む共通の関数。
#
# スクリプトは 2 つのイメージで動く。pg_dump / pg_restore は postgres のイメージ（Debian の dash）、
# rclone は公式の rclone のイメージ（Alpine の busybox sh）。どちらでも動くよう POSIX sh で書く。
# 本番の CronJob（chart の ConfigMap からマウント）と compose の backup profile（そのままマウント）が
# 同じファイルを使う。接続先と鍵はすべて環境変数で受け取り、本番（R2）か開発（rustfs）かで
# 分岐しない。変わるのは値だけ。
#
# 環境変数
#   BACKUP_WORK_DIR        dump を置く作業ディレクトリ。2 つのコンテナが共有する
#   PGHOST · PGPORT        postgres の接続先（PGPORT の既定は 5432）
#   POSTGRES_USER · POSTGRES_PASSWORD · POSTGRES_DB
#                          postgres のコンテナと同じ名前で受け取る。POSTGRES_DB はバックアップする DB
#   BACKUP_S3_PROVIDER     rclone の S3 の provider（R2 は Cloudflare、rustfs は Other）
#   BACKUP_S3_ENDPOINT · BACKUP_S3_REGION · BACKUP_S3_BUCKET · BACKUP_S3_PREFIX
#   S3_ACCESS_KEY_ID · S3_SECRET_ACCESS_KEY
#   BACKUP_CRYPT_PASSWORD  rclone の crypt のパスワード（rclone obscure を通した値）

set -eu

# POSIX sh には local が無い。関数の中の変数は _ で始め、呼び出し元の変数を上書きしない。

log() {
  printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"
}

die() {
  log "ERROR: $*" >&2
  exit 1
}

# require NAME... : 空の環境変数があれば止める。
require() {
  for _name in "$@"; do
    eval "[ -n \"\${$_name:-}\" ]" || die "環境変数 $_name が空"
  done
}

# size_of FILE : バイト数。
size_of() {
  wc -c <"$1" | tr -d ' '
}

# dump のファイル名の形（<DB 名>-<UTC の YYYYmmddTHHMMSSZ>.dump）に合うか。
is_dump_name() {
  printf '%s\n' "$1" | grep -Eq '^[A-Za-z0-9_]+-[0-9]{8}T[0-9]{6}Z\.dump$'
}

# 作業ディレクトリの dump（と書きかけ）を消す。k8s の emptyDir は Pod ごとに空だが、
# compose のボリュームは前の回の dump が残っている。
clear_work() {
  require BACKUP_WORK_DIR
  rm -f "$BACKUP_WORK_DIR"/*.dump "$BACKUP_WORK_DIR"/.*.partial
}

# work_dump : 作業ディレクトリの dump のパス。無いか 2 つ以上あれば止める。
work_dump() {
  require BACKUP_WORK_DIR
  _found=""
  for _f in "$BACKUP_WORK_DIR"/*.dump; do
    [ -f "$_f" ] || continue
    [ -z "$_found" ] || die "$BACKUP_WORK_DIR に dump が 2 つ以上ある"
    _found=$_f
  done
  [ -n "$_found" ] || die "$BACKUP_WORK_DIR に dump が無い"
  printf '%s\n' "$_found"
}

# libpq の環境変数を組む。パスワードは PGPASSWORD で渡す（引数に出さない）。
use_postgres() {
  require PGHOST POSTGRES_USER POSTGRES_PASSWORD POSTGRES_DB
  PGPORT=${PGPORT:-5432}
  PGUSER=$POSTGRES_USER
  PGPASSWORD=$POSTGRES_PASSWORD
  PGCONNECT_TIMEOUT=${PGCONNECT_TIMEOUT:-10}
  PGAPPNAME=d-party-backup
  export PGPORT PGUSER PGPASSWORD PGCONNECT_TIMEOUT PGAPPNAME
}

# postgres に届くまで待つ（最大 60 秒）。k3s の NetworkPolicy は、起動したばかりの Pod の通信を、
# 許可が反映されるまでの数秒間拒む（Connection refused）。postgres の再起動中も待つ。
wait_postgres() {
  _tries=0
  until pg_isready --quiet --timeout=5; do
    _tries=$((_tries + 1))
    [ "$_tries" -lt 30 ] || die "postgres（$PGHOST:$PGPORT）に届かない"
    sleep 2
  done
}

# psql を、結果だけを 1 行ずつ返す形で呼ぶ（~/.psqlrc を読まない · パスワードを聞かない）。
psql_q() {
  psql --no-psqlrc --no-password --quiet --tuples-only --no-align --set ON_ERROR_STOP=1 "$@"
}

# rclone の remote を環境変数（RCLONE_CONFIG_<名前>_<キー>）で組む。設定ファイルは使わない。
#   store: 保存先の S3 互換ストレージ
#   enc:   store:<bucket>/<prefix> の上の crypt。スクリプトはこちらだけを読み書きする
use_rclone() {
  require BACKUP_S3_PROVIDER BACKUP_S3_ENDPOINT BACKUP_S3_REGION BACKUP_S3_BUCKET \
    S3_ACCESS_KEY_ID S3_SECRET_ACCESS_KEY BACKUP_CRYPT_PASSWORD
  _prefix=${BACKUP_S3_PREFIX:-}
  _prefix=${_prefix#/}
  _prefix=${_prefix%/}

  # 設定ファイルを探さず、設定はメモリにだけ持つ（書き込める HOME が無くても動く）。
  export RCLONE_CONFIG=/dev/null
  # R2 はたまに失敗する。1 回の操作（送る · 取り出す · 一覧）を 30 秒おきに 5 回までやり直し、
  # その中の HTTP の要求は 20 回までやり直す（既定は 3 回 · 間を空けない · 10 回）。
  # それでも駄目なら Job が Pod ごとやり直す（chart の backoffLimit）。
  export RCLONE_RETRIES=5
  export RCLONE_RETRIES_SLEEP=30s
  export RCLONE_LOW_LEVEL_RETRIES=20

  export RCLONE_CONFIG_STORE_TYPE=s3
  export RCLONE_CONFIG_STORE_PROVIDER="$BACKUP_S3_PROVIDER"
  export RCLONE_CONFIG_STORE_ENDPOINT="$BACKUP_S3_ENDPOINT"
  export RCLONE_CONFIG_STORE_REGION="$BACKUP_S3_REGION"
  export RCLONE_CONFIG_STORE_ACCESS_KEY_ID="$S3_ACCESS_KEY_ID"
  export RCLONE_CONFIG_STORE_SECRET_ACCESS_KEY="$S3_SECRET_ACCESS_KEY"
  # 本番のトークンはバケット 1 つのオブジェクトにしか権限が無いので、バケットを確かめたり
  # 作ったりしない（バケットはユーザーが作る）。
  export RCLONE_CONFIG_STORE_NO_CHECK_BUCKET=true

  # 中身だけを暗号化し、名前はそのままにする（日付で一覧でき、ライフサイクルルールも効く）。
  # 保存先での名前は <ファイル名>.bin になる。
  export RCLONE_CONFIG_ENC_TYPE=crypt
  export RCLONE_CONFIG_ENC_REMOTE="store:$BACKUP_S3_BUCKET${_prefix:+/$_prefix}"
  export RCLONE_CONFIG_ENC_PASSWORD="$BACKUP_CRYPT_PASSWORD"
  export RCLONE_CONFIG_ENC_FILENAME_ENCRYPTION=off
  export RCLONE_CONFIG_ENC_DIRECTORY_NAME_ENCRYPTION=false
}

# remote_size NAME : enc: にある NAME の、復号した後のバイト数。無ければ空。
# rclone lsl は、無いファイルを指しても 0 で終わる（何も出さない）。
remote_size() {
  rclone lsl "enc:$1" | awk 'NR == 1 { print $1 }'
}
