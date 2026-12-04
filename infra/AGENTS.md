# AGENTS.md — infra

Raspberry Pi (arm64) の k3s クラスタへ Helm でデプロイし、Argo CD で GitOps する。
手順と構成図は [README.md](README.md) と [platform/README.md](platform/README.md)。

```
helm/d-party/   d-party の Helm chart（nginx · django · frontend · postgres · redis · migrate hook
                · close-expired-rooms CronJob · networkpolicy · priorityclass · ingress（任意））
platform/       クラスタ共有の基盤（ローカルレジストリと各ノードの registries.yaml）
cloudflare/     オリジン到達不能時にメンテナンスページを返す Cloudflare Worker（手動で wrangler deploy）
build/          rootless BuildKit で arm64 ネイティブビルドし、共有レジストリへ push する Job
argocd/         Argo CD Application の雛形（実体は運用リポジトリ）
```

## docker compose との違い

- ドメインと TLS は Cloudflare Tunnel（cloudflared）がエッジで終端する。chart は
  クラスタ内 HTTP だけを扱い、nginx は `ClusterIP`。cloudflared・ドメイン・Argo CD 本体は
  別の運用リポジトリの管轄。
- 同じクラスタに他サービスが同居する前提。リソース名は release 名で prefix し、namespace は固定しない。
  `replicaCount` の既定は 1。
- postgres / redis は chart に同梱し、他サービスと共有しない。`NetworkPolicy` で同じ release
  からしか届かないようにし、`PriorityClass`（stateful > app）でメモリ逼迫時も DB を守る。
- redis は永続化しない。在室情報（参加者・ホスト）も持つので、redis の Pod が再起動すると進行中の
  ルームは終了する。`maxmemory` を付けるなら eviction は無効（noeviction）のままにする。
- どのコンテナも root で動かさない（`allowPrivilegeEscalation: false` · capabilities は全部落とす）。
  nginx は公式イメージの uid 101 で 8080 を listen し（Service が 80 から向ける）、書き込みは emptyDir の
  `/var/cache/nginx` · `/tmp` だけ。postgres / redis は公式イメージの uid 999 で直接動かす（root の
  entrypoint が chown して gosu で降りる経路を通らない。既存の PGDATA は uid 999 の所有なのでそのまま開ける）。
  どの Pod も Kubernetes API を使わないので、ServiceAccount のトークンはマウントしない。
- `platform/` は d-party の持ち物ではない。chart は「既にある共有レジストリ」として参照するだけ。
- `SECRET_KEY` / `POSTGRES_PASSWORD` は values に書かず `secret.existingSecret` で渡す。
  `config.MY_DOMAIN` は 1 ドメインのみ。
- backend イメージは compose と同じものを使い、gunicorn の設定は env で上書きする。
  django はローリング更新で新 Pod を先に Ready にする。既存の WebSocket は旧 Pod の停止時に
  1012 で切れるが、backend は切れた参加者を 60 秒「離席」として残し、拡張機能が新 Pod へ自動で
  つなぎ直して同じ参加者として戻る（backend の AGENTS.md「離席と再接続」）。インフラ側の設定は要らない。
  - 在室情報は redis にあるので、django の入れ替えでは消えない。redis の再起動は救えない（ルーム終了）。
  - migrate は post-upgrade hook で、新 Pod が動き出した後に走る。入室 · 再接続の経路が新しい
    マイグレーションに依存すると、その間の再接続が失敗する。入室の経路は旧スキーマでも動くように書く。
  - 自動再接続しない旧拡張機能の利用者は、これまでどおり切断になる（招待リンクから入り直す）。

## メンテナンスページ

- ページは `helm/d-party/files/maintenance.html` の 1 本だけ。chart の nginx（ConfigMap に
  取り込んでマウントする）と `cloudflare/maintenance-worker` が同じファイルを使う。
  外部の CSS や画像を読ませない（オリジンが落ちているときに出すページなので）。
- nginx は upstream に届かないとき（502 / 504）と計画メンテナンス（`nginx.maintenance.enabled`）の
  ときにこのページを 503 で返す。`proxy_intercept_errors` は入れない。django が返す
  `/api/v1/health` の 503 をそのまま通すため。
- `/healthz` はメンテナンス中も 200 のままにする（nginx の probe が使う）。
- `/api/v1/announcements` はメンテナンス中も django へ通す（メンテナンスの告知に使うため）。
  `/api/v1/health` は通さない（静的ページの 503 で拡張機能の「ルームを作成」を止める）。
- Worker は 503 を差し替えない（nginx のページと `/api/v1/health` を通すため）。手順は README の 7 章。

```bash
helm lint infra/helm/d-party --set secret.existingSecret=d-party-secret
helm template d-party infra/helm/d-party --set secret.existingSecret=d-party-secret | less
infra/scripts/nginx-conf-test.sh   # 本番の nginx.conf（ConfigMap）を nginx -t にかける（CI と同じ）

k3d cluster create d-party --agents 2
helm upgrade --install d-party infra/helm/d-party -n d-party --create-namespace \
  --set config.MY_DOMAIN=d-party.example --set secret.existingSecret=d-party-secret
k3d cluster delete d-party
```
