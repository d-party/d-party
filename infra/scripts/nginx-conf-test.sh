#!/usr/bin/env bash
# Helm が描く本番の nginx.conf（templates/nginx-configmap.yaml）を、values と同じイメージの
# nginx -t にかける。infra-ci.yml と gates.sh（infra）から呼ぶ。
#
#   infra/scripts/nginx-conf-test.sh                                   # 通常
#   infra/scripts/nginx-conf-test.sh --set nginx.maintenance.enabled=true  # 計画メンテナンス
#
# 引数はそのまま helm template に渡す。yq が無ければ yq のコンテナで読む。
set -euo pipefail

root=$(cd "$(dirname "$0")/../.." && pwd)
chart="$root/infra/helm/d-party"
# fullname は release 名がチャート名を含むときは release 名だけになる（_helpers.tpl）。
release=d-party
yq_image=mikefarah/yq:4

yq_() {
  if command -v yq >/dev/null 2>&1; then
    yq "$@"
  else
    docker run --rm -i "$yq_image" "$@"
  fi
}

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

helm template "$release" "$chart" --set secret.existingSecret=d-party-secret "$@" \
  --show-only templates/nginx-configmap.yaml >"$tmp/configmap.yaml"
yq_ '.data."nginx.conf"' <"$tmp/configmap.yaml" >"$tmp/nginx.conf"
image=$(yq_ '.nginx.image.repository + ":" + .nginx.image.tag' <"$chart/values.yaml")
echo "image: $image"

# nginx -t は upstream のホスト名を解決するので、Service 名をループバックへ向ける。
docker run --rm \
  --add-host "$release-django:127.0.0.1" \
  --add-host "$release-frontend:127.0.0.1" \
  -v "$tmp/nginx.conf:/etc/nginx/nginx.conf:ro" \
  "$image" nginx -t
