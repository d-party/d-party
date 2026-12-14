#!/usr/bin/env bash
# バックアップの chart（infra/helm/d-party-backup）を検査する。infra-ci.yml と gates.sh（infra）から呼ぶ。
#
#   infra/scripts/backup-chart-test.sh
#
# 1. helm lint
# 2. 本番の値（s3.endpoint · s3.bucket · existingSecret）が 1 つでも空なら render が止まること
# 3. 値が揃えば CronJob · NetworkPolicy と、手で戻す Job が組めること
# 4. 本体の chart（release 名 d-party）との約束が揃っていること。別の chart なので、本体の postgres の
#    Service 名 · ポート · Pod のラベル · パスワードの Secret · イメージを、バックアップの chart は既定の値で
#    指している。本体を変えてずれると、バックアップが postgres に届かない（NetworkPolicy · 接続先）。
#
# yq が無ければ yq のコンテナで読む。
set -euo pipefail

root=$(cd "$(dirname "$0")/../.." && pwd)
main_chart="$root/infra/helm/d-party"
backup_chart="$root/infra/helm/d-party-backup"
yq_image=mikefarah/yq:4

yq_() {
  if command -v yq >/dev/null 2>&1; then
    yq "$@"
  else
    docker run --rm -i "$yq_image" "$@"
  fi
}

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

values=(--set s3.endpoint=https://account.r2.cloudflarestorage.com
  --set s3.bucket=d-party-backup --set existingSecret=d-party-backup)

echo "== helm lint"
helm lint "$backup_chart" "${values[@]}"

echo "== 本番の値が空なら止まる"
for key in s3.endpoint s3.bucket existingSecret; do
  if helm template d-party-backup "$backup_chart" "${values[@]}" --set "$key=" >/dev/null 2>&1; then
    fail "$key が空でも render できてしまう"
  fi
  echo "$key が空: 止まる"
done

echo "== 値が揃えば組める"
backup=$(helm template d-party-backup "$backup_chart" "${values[@]}")
restore=$(helm template d-party-backup "$backup_chart" "${values[@]}" --set restore.enabled=true \
  --show-only templates/restore-job.yaml)
for kind in ConfigMap CronJob NetworkPolicy; do
  grep -q "^kind: $kind\$" <<<"$backup" || fail "$kind が無い"
done
grep -q '^kind: Job$' <<<"$restore" || fail "手で戻す Job が組めない"
echo "ConfigMap · CronJob · NetworkPolicy · 手で戻す Job"

echo "== 本体の chart との約束"
main=$(helm template d-party "$main_chart" --set secret.existingSecret=d-party-secret)
# key の順をそろえて 1 行の JSON で比べる。
pick() { yq_ -o=json -I=0 "sort_keys(..) | $1"; }

want=$(pick 'select(.kind == "Service" and .metadata.name == "d-party-postgres") | .metadata.name' <<<"$main")
got=$(pick 'select(.kind == "CronJob") | .spec.jobTemplate.spec.template.spec.initContainers[0].env[] | select(.name == "PGHOST") | .value' <<<"$backup")
[ -n "$want" ] && [ "$want" = "$got" ] || fail "接続先が本体の postgres の Service と違う（本体 $want · backup $got）"
echo "接続先: $got"

want=$(pick 'select(.kind == "Service" and .metadata.name == "d-party-postgres") | .spec.ports[0].port | tostring' <<<"$main")
got=$(pick 'select(.kind == "CronJob") | .spec.jobTemplate.spec.template.spec.initContainers[0].env[] | select(.name == "PGPORT") | .value' <<<"$backup")
[ "$want" = "$got" ] || fail "ポートが本体と違う（本体 $want · backup $got）"
echo "ポート: $got"

want=$(pick 'select(.kind == "StatefulSet" and .metadata.name == "d-party-postgres") | .spec.template.metadata.labels' <<<"$main")
got=$(pick 'select(.kind == "NetworkPolicy") | .spec.podSelector.matchLabels' <<<"$backup")
[ -n "$want" ] && [ "$want" = "$got" ] || fail "NetworkPolicy が選ぶラベルが本体の postgres の Pod と違う（本体 $want · backup $got）"
echo "postgres の Pod のラベル: $got"

pg_env='.spec.template.spec.containers[0].env[] | select(.name == "POSTGRES_PASSWORD") | .valueFrom.secretKeyRef'
want=$(pick "select(.kind == \"StatefulSet\" and .metadata.name == \"d-party-postgres\") | $pg_env" <<<"$main")
got=$(pick "select(.kind == \"CronJob\") | .spec.jobTemplate.spec.template.spec.initContainers[0].env[] | select(.name == \"POSTGRES_PASSWORD\") | .valueFrom.secretKeyRef" <<<"$backup")
[ -n "$want" ] && [ "$want" = "$got" ] || fail "パスワードの Secret が本体と違う（本体 $want · backup $got）"
echo "パスワードの Secret: $got"

want=$(pick 'select(.kind == "StatefulSet" and .metadata.name == "d-party-postgres") | .spec.template.spec.containers[0].image' <<<"$main")
got=$(pick 'select(.kind == "CronJob") | .spec.jobTemplate.spec.template.spec.initContainers[0].image' <<<"$backup")
[ "$want" = "$got" ] || fail "pg_dump のイメージが本体の postgres と違う（本体 $want · backup $got）。メジャー版を揃える"
echo "postgres のイメージ: $got"

echo
echo "OK"
