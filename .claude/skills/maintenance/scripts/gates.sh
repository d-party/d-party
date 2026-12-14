#!/usr/bin/env bash
# 保守用のローカルゲート。CI（.github/workflows/*-ci.yml · *-build.yml）と同じ検査を
# いまの作業ツリーに対して回し、結果を表で出す。
#
#   gates.sh                  すべての区分
#   gates.sh backend web      指定した区分だけ
#
# 区分:
#   backend   uv sync · ruff · mypy · makemigrations --check · pytest · license
#   web       pnpm install --frozen-lockfile · api:generate の drift · typecheck · lint · test ·
#             build · build-storybook · license（extension + frontend + packages/ui）
#   bundle    拡張機能の本番バンドル（build:prod と manifest の参照先）
#   smoke     frontend を起動して実際にページを叩く（web と同じ実行で回す。ビルドが無ければ FAIL）
#   compose   docker compose config（dev · loadtest · backup）
#   backup    バックアップから戻せること（infra/scripts/backup-restore-test.sh。Backup / CI と同じ）
#   nginx     compose.yml の nginx イメージでテンプレートを nginx -t にかける
#   infra     helm lint · helm template
#   repo      actionlint · shellcheck · yamllint
#   docker    backend / frontend のイメージをビルドする（数分かかる）
#
# 1 つ落ちても残りは回す（何が落ちるかを 1 回で知るため）。失敗があれば終了コード 1。
# SKIP は「通った」ではない。道具が無くて回せなかった検査なので、CI の結果で補う。
# ログは GATES_LOG_DIR（未指定なら一時ディレクトリ）に検査ごとに残る。落ちた検査は末尾
# GATES_TAIL 行（既定 25）を最後に出す。bundle は配布物の sha256 を bundle.sha256 に残す。
#
# shellcheck disable=SC2329
# 検査の本体は関数にして step へ引数で渡している。shellcheck からは未使用に見える。
set -uo pipefail

ROOT=$(git rev-parse --show-toplevel) || exit 2
cd "$ROOT" || exit 2

LOG_DIR=${GATES_LOG_DIR:-$(mktemp -d "${TMPDIR:-/tmp}/gates.XXXXXX")}
mkdir -p "$LOG_DIR"
LOG_DIR=$(cd "$LOG_DIR" && pwd) || exit 2 # 検査は cd した先で走るので、絶対パスにする

ALL_SECTIONS=(backend web bundle smoke compose backup nginx infra repo docker)
NAMES=()
STATUSES=()
SECONDS_TAKEN=()
NOTES=()

record() {
  NAMES+=("$1")
  STATUSES+=("$2")
  SECONDS_TAKEN+=("$3")
  NOTES+=("${4:-}")
}

# step <名前> <ルートからの作業ディレクトリ> <コマンド...>
step() {
  local name=$1 dir=$2
  shift 2
  local log start=$SECONDS
  log=$(printf '%s/%02d-%s.log' "$LOG_DIR" "${#NAMES[@]}" "$(printf '%s' "$name" | tr -cs 'A-Za-z0-9.-' '_')")
  printf '▶ %s\n' "$name"
  if (cd "$ROOT/$dir" && "$@") >"$log" 2>&1; then
    record "$name" PASS $((SECONDS - start))
  else
    record "$name" FAIL $((SECONDS - start)) "$log"
    printf '  ✗ FAIL（%s）\n' "$log"
  fi
}

skip() {
  record "$1" SKIP 0 "$2"
  printf '▷ %s: SKIP（%s）\n' "$1" "$2"
}

have() { command -v "$1" >/dev/null 2>&1; }

port_open() { (exec 3<>"/dev/tcp/$1/$2") 2>/dev/null; }

# ── backend ──────────────────────────────────────────────────────────────────
backend_license() {
  local allow
  allow=$(grep -v '^[[:space:]]*#' license-whitelist-python.txt | grep -v '^[[:space:]]*$' | paste -sd ';')
  uv run pip-licenses --include-system --partial-match --allow-only="$allow"
}

gate_backend() {
  # CI（Backend / CI）と同じダミー env。呼び出し側で設定済みならそれを使う。
  export SECRET_KEY="${SECRET_KEY:-django-insecure-local-test}"
  export DEBUG="${DEBUG:-1}"
  export MY_DOMAIN="${MY_DOMAIN:-localhost}"
  export D_ANIME_STORE_DOMAIN="${D_ANIME_STORE_DOMAIN:-animestore.docomo.ne.jp}"
  export TIME_ZONE="${TIME_ZONE:-Asia/Tokyo}"
  export LANGUAGE_CODE="${LANGUAGE_CODE:-ja}"
  export DATABASE_ENGINE="${DATABASE_ENGINE:-django.db.backends.postgresql}"
  export DATABASE_USER="${DATABASE_USER:-d_party}"
  export DATABASE_HOST="${DATABASE_HOST:-localhost}"
  export DATABASE_PORT="${DATABASE_PORT:-5432}"
  export POSTGRES_DB="${POSTGRES_DB:-d_party}"
  export POSTGRES_PASSWORD="${POSTGRES_PASSWORD:-password}"
  export REDIS_HOST="${REDIS_HOST:-localhost}"
  export REDIS_PORT="${REDIS_PORT:-6379}"
  export CHROME_EXTENSION_REQUIRED_VERSION="${CHROME_EXTENSION_REQUIRED_VERSION:-1.0.0}"

  # GitHub Actions ではジョブの services が postgres を立てている。
  if ! port_open "$DATABASE_HOST" "$DATABASE_PORT"; then
    step "backend: start postgres" . docker compose up -d --wait postgres
  fi

  step "backend: uv sync --frozen" backend uv sync --frozen
  step "backend: ruff format --check" backend uv run ruff format --check .
  step "backend: ruff check" backend uv run ruff check .
  step "backend: mypy" backend uv run mypy .
  step "backend: makemigrations --check" backend uv run python manage.py makemigrations --check --dry-run
  # Backend / CI の openapi ジョブと同じ。生成し直して、コミット済みの openapi.json と比べる。
  step "backend: openapi.json" backend uv run python manage.py spectacular \
    --format openapi-json --file openapi.json --validate --fail-on-warn
  step "backend: openapi.json drift" . generated_drift backend/openapi.json
  # --create-db: 古いテスト DB が残っていると偽の失敗が出る。
  step "backend: pytest" backend uv run pytest -q --create-db --cov
  step "backend: license" backend backend_license
}

# ── extension + frontend + packages/ui ───────────────────────────────────────
# 生成物に差分か未追跡のファイルがあれば失敗。git diff だけだと新しく生成されたファイルを見落とす。
generated_drift() {
  local changes
  changes=$(git status --porcelain --untracked-files=all -- "$@")
  [ -z "$changes" ] && return
  echo "$changes"
  git diff -- "$@"
  return 1
}

gate_web() {
  step "web: pnpm install --frozen-lockfile" . pnpm install --frozen-lockfile
  # 判定に使う実行は turbo のキャッシュを使わない。
  step "web: api:generate" . pnpm exec turbo run api:generate --force
  step "web: api:generate drift" . generated_drift \
    extension/src/infrastructure/api/generated frontend/src/infrastructure/api/generated
  step "web: typecheck" . pnpm exec turbo run typecheck --force
  step "web: lint" . pnpm exec turbo run lint --force
  step "web: test" . pnpm exec turbo run test --force
  step "web: build" . pnpm exec turbo run build --force
  step "web: build-storybook" . pnpm exec turbo run build-storybook --force
  step "web: license" . pnpm exec turbo run license:check
}

# ── 拡張機能の本番バンドル ───────────────────────────────────────────────────
# Extension / Build と同じ確認。rspack は黙って空の出力を出すことがある。
bundle_verify() {
  node "$ROOT/.github/scripts/verify-extension-bundle.mjs" . || return 1
  du -sh . | sed 's/^/bundle size: /'
  # 配布物の指紋。control と比べれば、更新が拡張機能の中身を変えたかどうかが分かる。
  find . -type f -print0 | sort -z | xargs -0 sha256sum >"$LOG_DIR/bundle.sha256" || return 1
  echo "bundle files: $(wc -l <"$LOG_DIR/bundle.sha256")（$LOG_DIR/bundle.sha256）"
}

gate_bundle() {
  step "bundle: extension build:prod" . pnpm --filter d-party-chrome-extension run build:prod
  step "bundle: manifest references" extension/dist bundle_verify
}

# ── frontend の起動確認 ──────────────────────────────────────────────────────
# ビルドが通っても実行時に落ちる更新（SSR · OG 画像 · ルーティング）を拾う。
expect_status() {
  local path=$1 want=$2 got
  got=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:${SMOKE_PORT}${path}")
  printf '%-40s %s（期待 %s）\n' "$path" "$got" "$want"
  [ "$got" = "$want" ]
}

smoke_frontend() {
  local pid rc=0 i ctype
  # Frontend / Build の「standalone 出力の確認」と同じ。無ければ落とす（SKIP にしない）。
  if [ ! -f .next/standalone/frontend/server.js ] || [ ! -d .next/static ]; then
    echo "frontend の standalone ビルドが無い。web と同じ実行で回す（gates.sh web smoke）"
    return 1
  fi
  # 先客がいると、古いビルドを叩いて通ってしまう。
  if port_open 127.0.0.1 "$SMOKE_PORT"; then
    echo "${SMOKE_PORT} 番が使われている。残っているサーバを止めるか SMOKE_PORT を変える"
    return 1
  fi
  # standalone 出力なので next start ではなく server.js を起動する（本番イメージと同じ）。
  # 繰り返し回しても入れ子にならないよう、中身を写す。
  mkdir -p .next/standalone/frontend/.next/static .next/standalone/frontend/public
  cp -R .next/static/. .next/standalone/frontend/.next/static/ || return 1
  if [ -d public ]; then cp -R public/. .next/standalone/frontend/public/ || return 1; fi
  PORT=$SMOKE_PORT HOSTNAME=127.0.0.1 setsid node .next/standalone/frontend/server.js &
  pid=$!
  # 途中で止められてもサーバを残さない（step がサブシェルで呼ぶので、trap はここで閉じる）。
  trap 'kill -- "-$pid" 2>/dev/null' EXIT
  trap 'exit 1' INT TERM
  for i in $(seq 1 60); do
    port_open 127.0.0.1 "$SMOKE_PORT" && break
    sleep 1
  done
  if ! kill -0 "$pid" 2>/dev/null || ! port_open 127.0.0.1 "$SMOKE_PORT"; then
    echo "server.js が ${SMOKE_PORT} 番で起動しなかった"
    return 1
  fi

  for path in / /docs /qa /privacy /stats '/room?code=testRoom123' \
    /anime-store/lobby/test-room-123 /dmm-tv/lobby/test-room-123 /anime-store/lobby/probe; do
    expect_status "$path" 200 || rc=1
  done
  # 【暫定】旧「使い方」は /docs へ 307 で転送する（古い版の拡張機能が開く）。
  # 外すときは frontend/AGENTS.md の「利用マニュアル /docs」を参照。
  expect_status /usage 307 || rc=1
  expect_status /nope 404 || rc=1

  # 拡張機能との DOM 契約（コードで開くロビー · 両サービスの id で開くロビー · 古い版を見分ける probe）。壊れるとロビーから
  # ルームへ遷移できなくなる。古い版は一度しか探さないので、サーバーが描いた HTML にあること。
  # 末尾に / を付けると 308 が返り、本文が空になる。
  for path in '/room?code=testRoom123' /anime-store/lobby/test-room-123 /dmm-tv/lobby/test-room-123 \
    /anime-store/lobby/probe; do
    if grep -q chrome_extension_field <<<"$(curl -s "http://127.0.0.1:${SMOKE_PORT}$path")"; then
      echo "chrome_extension_field: あり $path"
    else
      echo "chrome_extension_field: なし $path"
      rc=1
    fi
  done

  # OG 画像（Satori + 日本語フォント）が実際に PNG を返すか。
  for path in '/room/og-image?code=testRoom123' /anime-store/lobby/test/opengraph-image \
    /dmm-tv/lobby/test/opengraph-image; do
    ctype=$(curl -s -o /dev/null -w '%{http_code} %{content_type}' "http://127.0.0.1:${SMOKE_PORT}$path")
    echo "opengraph-image: $ctype $path"
    [ "$ctype" = "200 image/png" ] || rc=1
  done

  kill -- "-$pid" 2>/dev/null || kill "$pid" 2>/dev/null
  wait "$pid" 2>/dev/null
  return "$rc"
}

gate_smoke() {
  export SMOKE_PORT="${SMOKE_PORT:-3111}"
  step "smoke: frontend" frontend smoke_frontend
}

# ── docker compose ───────────────────────────────────────────────────────────
gate_compose() {
  step "compose: dev" . docker compose config -q
  step "compose: loadtest" . docker compose -f compose.yml -f compose.override.yml \
    -f compose.loadtest.yml --profile loadtest config -q
  step "compose: backup" . docker compose --profile backup config -q
}

# ── バックアップ ─────────────────────────────────────────────────────────────
# compose の backup profile（本番の CronJob と同じスクリプト）で dump → 暗号化して rustfs へ →
# 別の DB へ戻す → 全テーブルを比べる。起動した postgres · rustfs はスクリプトが止める。
gate_backup() {
  if ! have docker; then
    skip "backup: backup → restore" "docker が無い"
    return
  fi
  step "backup: backup → restore" . infra/scripts/backup-restore-test.sh
}

# ── nginx ────────────────────────────────────────────────────────────────────
# WebServer / CI はイメージを固定で持つので、compose の nginx を上げる PR は CI では検査されない。
# ここでは compose が実際に使うイメージでテンプレートを検査する。
nginx_test() {
  local template=$1 image
  image=$(docker compose config --format json | jq -r '.services.nginx.image')
  echo "image: $image"
  # shellcheck disable=SC2016
  # コンテナ内の sh に渡す。$MY_DOMAIN などはここで展開しない。
  docker run --rm \
    -e MY_DOMAIN=localhost -e DJANGO_UPSTREAM=127.0.0.1:8000 -e FRONTEND_UPSTREAM=127.0.0.1:3000 \
    -v "$ROOT/$template:/etc/nginx/templates/default.conf.template:ro" \
    -v "$ROOT/nginx/mime.types:/etc/nginx/mime.types:ro" \
    --entrypoint sh "$image" -c '
      envsubst "\$MY_DOMAIN \$DJANGO_UPSTREAM \$FRONTEND_UPSTREAM" \
        < /etc/nginx/templates/default.conf.template > /etc/nginx/conf.d/default.conf
      nginx -t'
}

gate_nginx() {
  step "nginx: template" . nginx_test nginx/templates/http.conf.template
}

# ── infra ────────────────────────────────────────────────────────────────────
# 検査は infra-ci.yml と揃える。秘密値は既定を持たないので、外部 Secret 名か平文を渡す。
helm_lint() {
  helm lint infra/helm/d-party --set secret.existingSecret=d-party-secret
}

helm_template_generated_secret() {
  helm template d-party infra/helm/d-party \
    --set secret.SECRET_KEY=ci --set secret.POSTGRES_PASSWORD=ci >/dev/null
}

# 秘密値なしで render できてしまったら失敗。
helm_template_no_secret_rejected() {
  if helm template d-party infra/helm/d-party >/dev/null 2>&1; then
    echo "秘密値なしで render できてしまう"
    return 1
  fi
}

helm_template_prod() {
  helm template d-party infra/helm/d-party \
    --set config.MY_DOMAIN=d-party.example \
    --set secret.existingSecret=d-party-secret >/dev/null
}

# バックアップ（postgres-backup CronJob）は既定で出さない。出力を受けてから grep する
# （パイプだと、grep -q が先に終わったときの helm の SIGPIPE で見逃す）。
helm_template_backup_off() {
  local rendered
  rendered=$(helm template d-party infra/helm/d-party --set secret.existingSecret=d-party-secret) || return 1
  if grep -q postgres-backup <<<"$rendered"; then
    echo "既定で backup のリソースが出ている"
    return 1
  fi
}

HELM_BACKUP=(--set secret.existingSecret=d-party-secret --set backup.enabled=true
  --set backup.s3.endpoint=https://account.r2.cloudflarestorage.com
  --set backup.s3.bucket=d-party-backup --set backup.existingSecret=d-party-backup)

# 有効にしたとき、本番の値（endpoint · bucket · Secret）が 1 つでも空なら render を止める。
helm_template_backup_rejected() {
  local key
  for key in backup.s3.endpoint backup.s3.bucket backup.existingSecret; do
    if helm template d-party infra/helm/d-party "${HELM_BACKUP[@]}" --set "$key=" >/dev/null 2>&1; then
      echo "$key が空でも render できてしまう"
      return 1
    fi
  done
}

# 値が揃えば CronJob と、手で戻す Job が組める。
helm_template_backup_on() {
  helm template d-party infra/helm/d-party "${HELM_BACKUP[@]}" \
    --show-only templates/postgres-backup-cronjob.yaml >/dev/null &&
    helm template d-party infra/helm/d-party "${HELM_BACKUP[@]}" --set backup.restore.enabled=true \
      --show-only templates/postgres-restore-job.yaml >/dev/null
}

gate_infra() {
  if ! have helm; then
    skip "infra: helm" "helm が無い"
    return
  fi
  step "infra: helm lint" . helm_lint
  step "infra: helm template (chart-generated secret)" . helm_template_generated_secret
  step "infra: helm template (no secret is rejected)" . helm_template_no_secret_rejected
  step "infra: helm template (existingSecret + domain)" . helm_template_prod
  step "infra: helm template (backup is off by default)" . helm_template_backup_off
  step "infra: helm template (backup without required values is rejected)" . helm_template_backup_rejected
  step "infra: helm template (backup enabled)" . helm_template_backup_on
  if have docker; then
    step "infra: nginx -t (production config)" . infra/scripts/nginx-conf-test.sh
    step "infra: nginx -t (production config, maintenance)" . infra/scripts/nginx-conf-test.sh --set nginx.maintenance.enabled=true
  else
    skip "infra: nginx -t (production config)" "docker が無い"
  fi
}

# ── リポジトリ全体 ───────────────────────────────────────────────────────────
# CI はクリーンな checkout を見る。手元の未追跡ファイルを巻き込まないよう、追跡中のものに絞る。
shellcheck_all() {
  local files
  mapfile -t files < <(git ls-files '*.sh')
  shellcheck "${files[@]}"
}

yamllint_all() {
  local files
  mapfile -t files < <(git ls-files '*.yml' '*.yaml' '.yamllint')
  yamllint "${files[@]}"
}

gate_repo() {
  if have actionlint; then step "repo: actionlint" . actionlint; else skip "repo: actionlint" "actionlint が無い"; fi
  if have shellcheck; then step "repo: shellcheck" . shellcheck_all; else skip "repo: shellcheck" "shellcheck が無い"; fi
  if have yamllint; then step "repo: yamllint" . yamllint_all; else skip "repo: yamllint" "yamllint が無い"; fi
}

# ── イメージのビルド ─────────────────────────────────────────────────────────
# 起動後の疎通（migrate · API 応答 · ページ疎通）と hadolint · dockle は
# Backend / Build · Frontend / Build が PR ごとに見る。
gate_docker() {
  step "docker: backend image" . docker build -t d-party-backend:gates backend
  step "docker: frontend image" . docker build -f frontend/Dockerfile -t d-party-frontend:gates .
}

# ── 実行 ─────────────────────────────────────────────────────────────────────
if [ $# -eq 0 ]; then
  SECTIONS=("${ALL_SECTIONS[@]}")
else
  SECTIONS=("$@")
fi

# 途中まで回してから止まらないよう、名前を先に確かめる。
for section in "${SECTIONS[@]}"; do
  case " ${ALL_SECTIONS[*]} " in
    *" $section "*) ;;
    *)
      echo "unknown section: $section（${ALL_SECTIONS[*]}）" >&2
      exit 2
      ;;
  esac
done

for section in "${SECTIONS[@]}"; do
  case "$section" in
    backend) gate_backend ;;
    web) gate_web ;;
    bundle) gate_bundle ;;
    smoke) gate_smoke ;;
    compose) gate_compose ;;
    backup) gate_backup ;;
    nginx) gate_nginx ;;
    infra) gate_infra ;;
    repo) gate_repo ;;
    docker) gate_docker ;;
  esac
done

failed=0
printf '\n%-50s %-6s %5s\n' "CHECK" "RESULT" "SEC"
for i in "${!NAMES[@]}"; do
  printf '%-50s %-6s %5s  %s\n' "${NAMES[$i]}" "${STATUSES[$i]}" "${SECONDS_TAKEN[$i]}" "${NOTES[$i]}"
  [ "${STATUSES[$i]}" = FAIL ] && failed=1
done

# 落ちた検査はログの末尾を出す。足りなければログを grep する（全部は読まない）。
for i in "${!NAMES[@]}"; do
  [ "${STATUSES[$i]}" = FAIL ] || continue
  printf '\n── %s（末尾 %s 行）\n' "${NAMES[$i]}" "${GATES_TAIL:-25}"
  tail -n "${GATES_TAIL:-25}" "${NOTES[$i]}"
done
printf '\nログ: %s\n' "$LOG_DIR"
exit "$failed"
