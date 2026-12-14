# AGENTS.md — infra

Raspberry Pi (arm64) の k3s クラスタへ Helm でデプロイし、Argo CD で GitOps する。
手順と構成図は [README.md](README.md) と [platform/README.md](platform/README.md)。

```
helm/d-party/   d-party の Helm chart（nginx · django · frontend · postgres · redis · migrate hook
                · close-expired-rooms CronJob · networkpolicy · priorityclass · ingress（任意））
helm/d-party-backup/  PostgreSQL のバックアップの chart（R2 へ送る CronJob · 手で戻す Job · NetworkPolicy）。
                別の Application で入れる
platform/       クラスタの立ち上げ手順（ノード OS · k3s · 共有 PriorityClass。d-party 専用ではない）
cloudflare/     オリジン到達不能時にメンテナンスページを返す Cloudflare Worker（手動で wrangler deploy）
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
- `platform/` は d-party の持ち物ではない（クラスタの立ち上げ手順）。
- イメージは GHCR だけから取る（`Release` ワークフローが版のタグで push し、argocd-image-updater が書き換える）。
  クラスタ内のローカルレジストリと BuildKit の Job は廃止した（認証なしで LAN に開いていた。`platform/README.md`）。
  戻すなら、認証 · 30500 を LAN から閉じるファイアウォール · 削除の無効化 · 変わらないタグで配ることを先に用意する。
- postgres は毎日 `pg_dump -Fc` を rclone で Cloudflare R2 へ送る（README §3.8）。dump は暗号化しない
  （鍵をなくして戻せなくなることを避ける。利用者の個人情報は DB にほぼ無い）。代わりに、漏れるとそのまま
  使える管理画面のセッション（`django_session`）の中身は dump に入れない。DB に機微なものを足すなら、
  dump から外すか、暗号化を入れ直す。chart は
  本体と分けた `helm/d-party-backup` で、Argo CD の Application も分ける（R2 はたまに失敗する。失敗で Degraded に
  なっても本体の同期 · migrate を止めない）。本体の chart にはバックアップのものを入れない。本体の postgres
  の Service · Pod のラベル · Secret · イメージを既定の値で指すので、本体を変えたら合わせる
  （`infra/scripts/backup-chart-test.sh` が Infra / CI で確かめる）。スクリプトは `helm/d-party-backup/files/` の
  1 か所で、CronJob（ConfigMap）と compose の backup profile（R2 の代わりに rustfs）が同じファイルを使う。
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

## 訪問者ごとの上限（nginx）

- 本番（`templates/nginx-configmap.yaml`）と dev（`nginx/templates/http.conf.template`）は同じ上限を持つ。
  片方だけ変えない。
  - WebSocket（`/anime-store/party/` · `/dmm-tv/party/`）: 同時接続 30 本（`limit_conn`）、張り直しは
    1 秒に 2 本 · burst 30（`limit_req`）。
  - REST API（`/api/`）: 1 秒に 20 回 · burst 50。
  - 超えたら 429。管理画面は django-axes が見るので nginx では絞らない。
- キーは `CF-Connecting-IP`（Cloudflare が上書きするので訪問者は偽れない）。IPv6 は /56 でまとめる（backend の
  `d_party/client_ip.py` と同じ単位。1 契約者が /56〜/48 を持つので、アドレスごとに数えると、その中でアドレスを
  替えるだけで上限を逃れられる）。まとめるのは `map` の正規表現で、先頭の 3 グループと 4 つ目の上位 8 bit を取る。
  2 つ目より前を「::」で省いた形と IPv4 はアドレスのまま数える。ヘッダーが無いリクエストは
  キーが空になり数えない（クラスタ内の Pod · dev）。経路の設定ミスで全員が cloudflared の IP に
  見えても、全員を一緒に止めないため。代わりに、Cloudflare を通らずに nginx へ届く経路を作ると上限が
  効かない（`backend/AGENTS.md` の django-axes と同じ前提）。
- frontend の SSR は `BACKEND_INTERNAL_ORIGIN` で django を直に呼ぶので、この上限を通らない。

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
infra/scripts/backup-chart-test.sh # バックアップの chart（lint · 値の欠け · 本体の chart との約束。CI と同じ）
infra/scripts/backup-restore-test.sh # compose でバックアップ → 戻す → 全テーブルが一致（Backup / CI と同じ）

k3d cluster create d-party --agents 2
helm upgrade --install d-party infra/helm/d-party -n d-party --create-namespace \
  --set config.MY_DOMAIN=d-party.example --set secret.existingSecret=d-party-secret
k3d cluster delete d-party
```
