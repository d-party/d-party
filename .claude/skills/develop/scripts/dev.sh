#!/usr/bin/env bash
# 開発環境を、いまのチェックアウト（git worktree でもよい）のコードで起動する。
#
#   dev.sh [up]          pnpm install → compose（django のイメージを build し、healthy まで待つ）→
#                        migrate · collectstatic → 拡張機能の watch ビルド → Storybook → 疎通確認
#   dev.sh up --switch   別のチェックアウトのスタックが動いていれば、それを down してから起動する
#   dev.sh status        疎通確認だけをする（何も起動しない）
#   dev.sh down          拡張機能の watch と Storybook を止め、compose のコンテナを消す
#                        （DB と node_modules のボリュームは残る）
#
# compose.yml の container_name が固定なので、スタックを動かせるのは同時に 1 つのチェックアウトだけ。
# 別のチェックアウトのスタックが動いていたら、up は何も変えずに終了コード 3 で止まる。
#
# 終了コード: 0 準備完了 / 1 失敗 / 2 使い方の誤り / 3 別のチェックアウトのスタックが動いている
# 疎通確認の宛先は DEV_URL（既定 http://localhost）。
# ログは <git dir>/d-party-dev/ に残る（チェックアウトごとに分かれ、コミットされない）。
set -uo pipefail

ROOT=$(git rev-parse --show-toplevel) || exit 2
cd "$ROOT" || exit 2

LOG_DIR="$(git rev-parse --absolute-git-dir)/d-party-dev"
mkdir -p "$LOG_DIR"
URL=${DEV_URL:-http://localhost}
WATCH_LOG="$LOG_DIR/extension-watch.log"
# rspack · storybook のコマンドラインにはチェックアウトの絶対パスが入る。それで自分のプロセスを見分ける。
ROOT_RE=$(printf '%s' "$ROOT" | sed 's/[][\.*^$+?(){}|]/\\&/g')
WATCH_PATTERN="$ROOT_RE/extension/node_modules/.*rspack.* build --watch"
# Storybook は「ディレクトリ:ポート」。package.json の script はどちらも 6006 番なので、番号を分けて両方を動かす。
STORYBOOKS=(extension:6006 frontend:6007)
# compose が bind mount の中に作るもの（ボリュームのマウント先 · collectstatic の出力先 · next dev の生成物）。
# 無い所へ docker が作ると root の所有になり、django の collectstatic やホストの next build · turbo が
# 書き込めない。起動の前に作っておき、root のものが残っていれば直す。
HOST_OWNED_DIRS=(backend/static frontend/.next .turbo)
HOST_OWNED_FILES=(frontend/next-env.d.ts)

NAMES=()
STATUSES=()
NOTES=()

record() {
  NAMES+=("$1")
  STATUSES+=("$2")
  NOTES+=("${3:-}")
}

print_table() {
  local i failed=0
  printf '\n%-36s %-6s %s\n' "CHECK" "RESULT" "NOTE"
  for i in "${!NAMES[@]}"; do
    printf '%-36s %-6s %s\n' "${NAMES[$i]}" "${STATUSES[$i]}" "${NOTES[$i]}"
    [ "${STATUSES[$i]}" = FAIL ] && failed=1
  done
  return "$failed"
}

# run <名前> <コマンド...>: 出力はログへ。落ちたら末尾を出す。
run() {
  local name=$1 log
  shift
  log="$LOG_DIR/$(printf '%s' "$name" | tr -cs 'A-Za-z0-9.-' '_').log"
  printf '▶ %s\n' "$name"
  if "$@" >"$log" 2>&1; then
    record "$name" OK
    return 0
  fi
  record "$name" FAIL "$log"
  printf '\n── %s（末尾 30 行。全体は %s）\n' "$name" "$log"
  tail -n 30 "$log"
  return 1
}

# このチェックアウトの compose が使うコンテナ名を、別の project のコンテナが持っていれば
# 「project <TAB> コンテナ名 <TAB> その project のディレクトリ」を出す。
foreign_stacks() {
  local cfg project name owner dir
  cfg=$(docker compose config --format json) || return 1
  project=$(jq -r .name <<<"$cfg")
  while read -r name; do
    owner=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$name" 2>/dev/null) || continue
    [ "$owner" = "$project" ] && continue
    dir=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$name")
    [ "$owner" = "<no value>" ] && owner=""
    [ "$dir" = "<no value>" ] && dir=""
    printf '%s\t%s\t%s\n' "$owner" "$name" "$dir"
  done < <(jq -r '.services[].container_name // empty' <<<"$cfg")
}

watch_running() { pgrep -f -- "$WATCH_PATTERN" >/dev/null; }

start_watch() {
  local i
  if watch_running; then
    record "extension: start watch" OK "動いているものを使う"
    return 0
  fi
  printf '▶ extension: start watch\n'
  # 前回のログの「compiled successfully」を拾わないよう、起動より先に空にする。
  : >"$WATCH_LOG"
  # setsid で端末とセッションから切り離す（このスクリプトや呼び出し元が終わっても残す）。
  # 入出力はサブシェルごと付け替え、exec で置き換える。サブシェルが残ると呼び出し元の
  # stdout を握ったままになり、`dev.sh up | ...` の読み手が終わらない。
  (cd extension && exec setsid nohup pnpm run dev) </dev/null >>"$WATCH_LOG" 2>&1 &
  for i in $(seq 1 180); do
    if grep -q 'compiled successfully' "$WATCH_LOG"; then
      record "extension: start watch" OK "${i} 秒"
      return 0
    fi
    # コンパイルエラーでも watch は残す（直して保存すれば再ビルドされる）。
    grep -qE 'compiled with|ERR_|ELIFECYCLE' "$WATCH_LOG" && break
    watch_running || [ "$i" -lt 10 ] || break
    sleep 1
  done
  record "extension: start watch" FAIL "$WATCH_LOG"
  printf '\n── extension: start watch（末尾 30 行）\n'
  tail -n 30 "$WATCH_LOG"
  return 1
}

storybook_log() { printf '%s/storybook-%s.log' "$LOG_DIR" "$1"; }
storybook_pattern() { printf '%s/%s/node_modules/.*storybook.* dev -p %s' "$ROOT_RE" "$1" "$2"; }
storybook_running() { pgrep -f -- "$(storybook_pattern "$1" "$2")" >/dev/null; }
# プロセスが居るだけでなく、story の一覧を返すところまで見る。
storybook_ready() {
  storybook_running "$1" "$2" &&
    [ "$(curl -s -o /dev/null -m 5 -w '%{http_code}' "http://localhost:$2/index.json")" = 200 ]
}

# 2 つを先に起動してから、まとめて待つ（並べて立ち上げる）。
start_storybooks() {
  local sb dir port log i
  local -A started=()
  for sb in "${STORYBOOKS[@]}"; do
    dir=${sb%%:*} port=${sb##*:}
    storybook_running "$dir" "$port" && continue
    printf '▶ storybook: start %s\n' "$dir"
    log=$(storybook_log "$dir")
    # --ci はブラウザを開かず、対話もしない。--exact-port は番号が塞がっていたら別の番号へ逃げずに落ちる
    # （案内する URL と食い違わせない）。切り離し方は start_watch と同じ。
    (cd "$dir" && exec setsid nohup pnpm exec storybook dev -p "$port" --ci --exact-port) </dev/null >"$log" 2>&1 &
    started[$dir]=1
  done
  for sb in "${STORYBOOKS[@]}"; do
    dir=${sb%%:*} port=${sb##*:}
    if [ -z "${started[$dir]:-}" ]; then
      record "storybook: start $dir" OK "動いているものを使う"
      continue
    fi
    log=$(storybook_log "$dir")
    for i in $(seq 1 180); do
      if storybook_ready "$dir" "$port"; then
        record "storybook: start $dir" OK
        continue 2
      fi
      storybook_running "$dir" "$port" || [ "$i" -lt 10 ] || break
      sleep 1
    done
    record "storybook: start $dir" FAIL "$log"
    printf '\n── storybook: start %s（末尾 30 行）\n' "$dir"
    tail -n 30 "$log"
  done
}

# HOST_OWNED_* のうち、いまのユーザーの所有でないもの
not_mine() {
  local p
  for p in "${HOST_OWNED_DIRS[@]}" "${HOST_OWNED_FILES[@]}"; do
    [ -e "$p" ] && [ "$(stat -c %u "$p")" != "$(id -u)" ] && printf '%s\n' "$p"
  done
  return 0
}

prepare_host_paths() {
  local f
  mkdir -p "${HOST_OWNED_DIRS[@]}"
  # 空でも置いておけば、next dev は上書きするだけなので所有者が変わらない。
  for f in "${HOST_OWNED_FILES[@]}"; do [ -e "$f" ] || : >"$f"; done
}

# 前に compose が root の所有で作ったものを、django のイメージの root で持ち主に戻す。
fix_host_owner() {
  local image paths=()
  mapfile -t paths < <(not_mine)
  [ ${#paths[@]} -eq 0 ] && return 0
  image=$(docker compose config --format json | jq -r .services.django.image) || return 1
  run "chown ${paths[*]}" docker run --rm -u 0 -v "$ROOT:/w" -w /w --entrypoint chown "$image" \
    -R "$(id -u):$(id -g)" "${paths[@]}"
}

check_http() {
  local name=$1 path=$2 want=$3 got
  got=$(curl -s -o /dev/null -m 60 -w '%{http_code}' "$URL$path")
  if [ "$got" = "$want" ]; then record "$name" OK "$path $got"; else record "$name" FAIL "$path $got（期待 $want）"; fi
}

checks() {
  local svc state health got sb dir port

  local -A states=()
  while IFS=$'\t' read -r svc state health; do
    states[$svc]="$state${health:+ $health}"
  done < <(docker compose ps --all --format json 2>/dev/null | jq -r -s 'flatten | .[] | [.Service, .State, .Health] | @tsv')
  while read -r svc; do
    state=${states[$svc]:-無い}
    case "$state" in
      "running healthy" | running) record "container: $svc" OK "$state" ;;
      *) record "container: $svc" FAIL "$state" ;;
    esac
  done < <(docker compose config --services)

  check_http "http: frontend" / 200
  check_http "http: health (django/db/redis)" /api/v1/health 200
  check_http "http: admin" /admin/login/ 200
  check_http "http: static (collectstatic)" /static/admin/css/base.css 200

  # 拡張機能との DOM 契約（コードで開くロビー · 両サービスの id で開くロビー · probe）。末尾に / を付けると 308 になり本文が空になる。
  for path in '/room?code=devCheck123' /anime-store/lobby/dev-check /dmm-tv/lobby/dev-check /anime-store/lobby/probe; do
    if grep -q chrome_extension_field <<<"$(curl -s -m 60 "$URL$path")"; then
      record "lobby: DOM contract $path" OK ".chrome_extension_field あり"
    else
      record "lobby: DOM contract $path" FAIL ".chrome_extension_field が無い"
    fi
  done

  # 101 を受けたあと curl はフレームを待ち続けるので、-m で切る（終了コード 28 は想定どおり）。
  got=$(curl -s -o /dev/null -m 3 -w '%{http_code}' --http1.1 \
    -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' \
    -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' -H 'Origin: https://animestore.docomo.ne.jp' \
    "$URL/anime-store/party/")
  if [ "$got" = 101 ]; then record "websocket" OK "/anime-store/party/ 101"; else record "websocket" FAIL "/anime-store/party/ $got（期待 101）"; fi
  got=$(curl -s -o /dev/null -m 3 -w '%{http_code}' --http1.1 \
    -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' \
    -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' -H 'Origin: https://tv.dmm.com' \
    "$URL/dmm-tv/party/")
  if [ "$got" = 101 ]; then record "websocket (dmm-tv)" OK "/dmm-tv/party/ 101"; else record "websocket (dmm-tv)" FAIL "/dmm-tv/party/ $got（期待 101）"; fi

  got=$(not_mine | paste -sd ' ')
  if [ -z "$got" ]; then record "host paths owner" OK; else record "host paths owner" FAIL "root などの所有: $got（up で直る）"; fi

  if watch_running; then record "extension: watch" OK "$WATCH_LOG"; else record "extension: watch" FAIL "動いていない"; fi
  if [ ! -f extension/dist/manifest.json ]; then
    record "extension: dist" FAIL "extension/dist/manifest.json が無い"
  elif jq -e 'tostring | test("localhost")' extension/dist/manifest.json >/dev/null; then
    record "extension: dist" OK "localhost 向け"
  else
    record "extension: dist" FAIL "localhost 向けでない（build:prod の出力？）"
  fi

  for sb in "${STORYBOOKS[@]}"; do
    dir=${sb%%:*} port=${sb##*:}
    if storybook_ready "$dir" "$port"; then
      record "storybook: $dir" OK "http://localhost:$port"
    else
      record "storybook: $dir" FAIL "動いていない · 応答しない（$(storybook_log "$dir")）"
    fi
  done
}

summary() {
  local kind="" admins sb
  [ "$(git rev-parse --git-dir)" != "$(git rev-parse --git-common-dir)" ] && kind="（worktree）"
  admins=$(docker compose exec -T django python manage.py shell -c \
    'from django.contrib.auth import get_user_model as m; print(m().objects.filter(is_superuser=True).count())' 2>/dev/null | tail -n 1)
  cat <<EOF

チェックアウト: $ROOT$kind
  アプリ    $URL
  管理画面  $URL/admin/
  拡張機能  chrome://extensions →「パッケージ化されていない拡張機能を読み込む」で $ROOT/extension/dist
            （同じパスを読み込み済みなら再読み込みだけ。保存するたびに再ビルドされる）
EOF
  for sb in "${STORYBOOKS[@]}"; do
    printf '  Storybook http://localhost:%s（%s）\n' "${sb##*:}" "${sb%%:*}"
  done
  echo "  ログ      docker compose logs -f django frontend · $WATCH_LOG · $LOG_DIR/storybook-*.log"
  [ "$admins" = 0 ] && echo "  管理画面のユーザーがいない: docker compose exec django python manage.py createsuperuser"
  return 0
}

cmd_up() {
  local switch=$1 conflicts owner
  if ! docker info >/dev/null 2>&1; then
    echo "docker が動いていない"
    return 1
  fi

  conflicts=$(foreign_stacks) || return 1
  if [ -n "$conflicts" ]; then
    if [ "$switch" != 1 ]; then
      echo "別のチェックアウトのスタックが動いている（コンテナ名が衝突する）:"
      awk -F'\t' '{ printf "  project %s · %s · %s\n", ($1 == "" ? "（compose の外）" : $1), $2, $3 }' <<<"$conflicts"
      echo "切り替えるなら dev.sh up --switch（向こうを docker compose down する。DB のデータとボリュームは残る）"
      return 3
    fi
    if grep -qx '' < <(cut -f1 <<<"$conflicts"); then
      echo "compose の外で作られたコンテナと名前が衝突する。手で消してからやり直す:"
      awk -F'\t' '$1 == "" { print "  " $2 }' <<<"$conflicts"
      return 1
    fi
    while read -r owner; do
      run "switch: down $owner" docker compose -p "$owner" down || return 1
    done < <(cut -f1 <<<"$conflicts" | sort -u)
  fi

  run "pnpm install" pnpm install --frozen-lockfile || return 1
  prepare_host_paths
  # django のイメージ（backend-django）はチェックアウト間で共有のタグなので、毎回このチェックアウトで build する。
  # frontend は初回に install とコンパイルで数分かかる。
  run "compose up --build --wait" docker compose up -d --build --wait --wait-timeout 900 || return 1
  fix_host_owner || return 1
  run "migrate" docker compose exec -T django python manage.py migrate --noinput || return 1
  run "collectstatic" docker compose exec -T django python manage.py collectstatic --noinput || return 1
  start_watch
  start_storybooks
  checks
}

cmd_status() {
  local conflicts
  conflicts=$(foreign_stacks)
  if [ -n "$conflicts" ]; then
    echo "このチェックアウトではなく、別のチェックアウトのスタックが動いている:"
    awk -F'\t' '{ printf "  project %s · %s · %s\n", $1, $2, $3 }' <<<"$conflicts"
  fi
  checks
}

cmd_down() {
  if watch_running; then
    run "extension: stop watch" pkill -f -- "$WATCH_PATTERN"
  fi
  local sb dir port
  for sb in "${STORYBOOKS[@]}"; do
    dir=${sb%%:*} port=${sb##*:}
    if storybook_running "$dir" "$port"; then
      run "storybook: stop $dir" pkill -f -- "$(storybook_pattern "$dir" "$port")"
    fi
  done
  run "compose down" docker compose down
}

sub=${1:-up}
[ $# -gt 0 ] && shift
case "$sub" in
  up)
    switch=0
    case "${1:-}" in
      --switch) switch=1 ;;
      "") ;;
      *)
        echo "unknown option: $1" >&2
        exit 2
        ;;
    esac
    cmd_up "$switch"
    rc=$?
    [ "$rc" = 3 ] && exit 3
    print_table || rc=1
    [ "$rc" = 0 ] && summary
    exit "$rc"
    ;;
  status)
    cmd_status
    print_table
    exit $?
    ;;
  down)
    cmd_down
    print_table
    exit $?
    ;;
  *)
    echo "usage: dev.sh [up [--switch] | status | down]" >&2
    exit 2
    ;;
esac
