# infra/ — k3s (Raspberry Pi 4B) 向けデプロイ

このディレクトリは、d-party の **サーバ実行部分（nginx 以降）** を Raspberry Pi 4B で
組んだ **k3s クラスタ**へデプロイするための設定です。

設計方針（重要）:

- このリポジトリが持つのは **d-party アプリ単体のクラスタ設定**です（Helm chart 1 本）。
  d-party は自分専用の postgres / redis を chart に同梱し、**他サービスとは共有しません**
  （別サービスが DB/Redis を要るなら、そのサービス側で別途立てる）。
- **ドメイン解決と TLS は Cloudflare Tunnel（cloudflared）がエッジで終端**します。
  cloudflared は各サービスの `nginx` Service をホスト名で振り分けるため、**同じ端末で
  d-party 以外のサービスも同居**できます（マルチテナント）。cloudflared 本体・ドメイン
  割り当て・Argo CD 本体の導入は **別の「クラスタ運用リポジトリ」**で扱います（後述）。
- **クラスタ共有の基盤（ローカルレジストリ＋ノードの containerd 設定）は
  [`platform/`](platform/README.md) に分離**しています。これは d-party 専用ではなく、
  同居する他サービスからも共用される singleton です（理想は別リポジトリへ切り出し）。
- DB/Redis は **NetworkPolicy で同 release 内からのみ到達可能**にし、stateful には
  **PriorityClass** を当てて、同居サービスのメモリ逼迫時にも DB が evict されにくくします。
- 更新中も新規接続を受けられるよう **新 Pod を先に Ready にするローリング更新**を前提に組んでいます
  （既存の WebSocket は旧 Pod の停止時に切れる。後述）。
- **CD は Argo CD（GitOps）**。運用リポジトリの `Application` がこの chart を参照します。

```
infra/
  helm/d-party/              ← d-party 単体の Helm chart（このリポジトリの本体）
    Chart.yaml values.yaml
    templates/               nginx · django · frontend · postgres · redis · migrate(hook)
                             · close-expired-rooms(CronJob) · networkpolicy · priorityclass · ingress(任意)
  platform/                  ← クラスタ共有の基盤（d-party 専用ではない。詳細は platform/README.md）
    registry.yaml            ← クラスタ内ローカルレジストリ（registry:2）＋ NodePort
    k3s-registries.yaml      ← ノードの /etc/rancher/k3s/registries.yaml スニペット
  build/
    buildkit-backend-job.yaml   ← d-party 固有: backend を共有レジストリへ push する Job
    buildkit-frontend-job.yaml  ← d-party 固有: frontend を共有レジストリへ push する Job
  argocd/
    application.example.yaml ← CD の入口サンプル（実体は運用リポジトリへ）
  README.md                  ← 本書
```

---

## 1. Raspberry Pi クラスタ構成図

### 物理／ネットワーク

```mermaid
flowchart TB
    subgraph internet[インターネット]
        U[利用者 / Chrome 拡張]
        CF[Cloudflare エッジ<br/>TLS 終端・複数ドメイン振り分け]
    end

    U -- "https / wss (443)" --> CF

    subgraph home[自宅 LAN]
        direction TB
        subgraph rpi[Raspberry Pi 4B クラスタ k3s]
            direction TB
            CFD[cloudflared Deployment<br/>tunnel クライアント<br/>※運用リポジトリ管理]
            subgraph cp[control-plane node: rpi-1]
                K3S[(k3s server<br/>+ CoreDNS + Traefik*)]
            end
            subgraph w1[worker: rpi-2]
                A[d-party workloads]
            end
            subgraph w2[worker: rpi-3]
                B[d-party workloads]
            end
        end
    end

    CF == "Cloudflare Tunnel (outbound, 開放ポート不要)" ==> CFD
    CFD -- "HTTP :80" --> NSVC[Service: d-party-nginx]
    NSVC --> A
    NSVC --> B
```

ポイント:

- **インバウンドのポート開放は不要**。cloudflared が Cloudflare へ *outbound* で
  トンネルを張るため、ルータのポートフォワードや固定 IP が要りません。
- TLS とドメイン（複数ドメイン含む）の振り分けは **Cloudflare 側**で完結します。
  クラスタ内は HTTP のみ。だから本 chart の nginx は **TLS 終端をやめて HTTP ルーティング専用**
  にしています（既存の `/api` `/admin` `/anime-store/party/` 振り分け・CORS・static 配信は流用）。
- `*` Traefik は k3s 同梱ですが、cloudflared を使う限り必須ではありません。

### 推奨ハードウェア／OS

| 項目 | 推奨 |
|---|---|
| ノード | Raspberry Pi 4B（4GB 以上、できれば 8GB）×3（1 control-plane + 2 worker） |
| ストレージ | **USB3 接続 SSD**（microSD は DB の書き込みで寿命が尽きるため非推奨） |
| OS | Raspberry Pi OS Lite (64-bit) もしくは Ubuntu Server 24.04 (arm64) |
| カーネル | cgroup v2 有効（`cgroup_enable=memory cgroup_memory=1` を `cmdline.txt` に） |

### クラスタ内コンポーネント（この chart が作るもの）

```mermaid
flowchart LR
    NGINX[nginx<br/>Deployment<br/>HTTP ルーティング] -->|/| FE[frontend<br/>Next.js]
    NGINX -->|/api /admin<br/>/anime-store/party WS| DJ[django<br/>ASGI/Channels]
    DJ --> PG[(postgres<br/>StatefulSet)]
    DJ --> RD[(redis<br/>Channels レイヤ)]
    NGINX -. initContainer .-> ST[collectstatic→emptyDir]
```

- **postgres / redis は公式イメージ（`postgres:19` / `redis:8.10`）+ 自前 StatefulSet**。
  > Bitnami の Helm chart は採用しません。Bitnami は 2025-08〜09 で公開カタログ
  > (`docker.io/bitnami`) を Legacy 化／削除し、無償の versioned イメージが
  > 廃止されました（出典: bitnami/charts#35164）。公式イメージなら ARM64 提供・
  > 継続メンテが確実です。
- static は **nginx Pod の initContainer**（backend イメージ）で `collectstatic` し、
  同 Pod の emptyDir 経由で配信（クロス Pod のボリューム共有を避ける）。

---

## 2. ローリング更新と WebSocket

同時視聴の WebSocket セッション状態は **Django プロセス内**に保持されます
（`streamer/consumers.py`。room/user の生死は Redis ではなくプロセスが持つ）。
更新時は「新 Pod を先に Ready にしてから旧 Pod を止める」方式で、新規接続を
受けられない時間を作りません。

**既存の WebSocket は旧 Pod の停止時に切れます。** uvicorn は SIGTERM を受けると開いている
WebSocket をすぐに close code `1012`（service restart）で閉じ、各接続の `disconnect` →
`leave_party` が DB を後始末します。拡張機能は自動で再接続しないので、利用者は
「サーバーとの通信が終了」の表示のあと、共有リンクからルームに入り直します
（ルームは DB に残っているので同じ URL で入れる）。

```mermaid
sequenceDiagram
    participant ArgoCD
    participant K8s as kube-scheduler
    participant Old as django(old)
    participant New as django(new)
    participant NX as nginx(endpoints)
    participant Cli as Chrome拡張(RoomSession)

    ArgoCD->>K8s: 新イメージへ更新
    K8s->>New: 新 Pod 起動 (maxSurge=1,maxUnavailable=0)
    New-->>K8s: Readiness OK
    K8s->>Old: SIGTERM + preStop(sleep)
    Note over Old,NX: preStop 中に Endpoints から除外<br/>→ 新規 WS は New へ
    Old-->>Cli: WebSocket を 1012 で close（disconnect → leave_party）
    Note over Cli: 自動再接続はしない
    Cli->>New: 利用者が共有リンクから入り直す（join）
```

実装上の効かせどころ（`values.yaml`）:

| 仕組み | 設定 | 既定 |
|---|---|---|
| 先出し起動 | `*.strategy.maxSurge=1` / `maxUnavailable=0` | 有効 |
| 終了猶予 | `django.terminationGracePeriodSeconds` | 120s |
| Endpoints 除外の伝播待ち | `django.preStopSleepSeconds` | 5s |
| gunicorn graceful（処理中の HTTP の完了待ち。WebSocket は待たない） | `django.gunicornGracefulTimeout`（`GUNICORN_CMD_ARGS` で注入） | 110s |
| nginx graceful | preStop `nginx -s quit` + `nginx.terminationGracePeriodSeconds` | 60s |
| WS 長時間タイムアウト | nginx `proxy_read/send_timeout 3600s` | 有効 |

> **ghost セッションの後始末**：グレースフル更新では旧 Pod の各 WS で `disconnect` が
> 発火し `leave_party` が DB を後始末します。ハードクラッシュ（OOM / ノード障害 /
> SIGKILL）では `disconnect` が走らず alive 行が残るため、起動時の
> `close_active_sessions` が **`updated_at` が 1 日以上前の alive 行だけ**を回収します
> （`updated_at` は保存時にしか動かないので、「セッションは 1 日以上続かない」ことが前提）。
> 回収したルームのリアクションは通常の終了と同じく `ReactionStat` へ畳み込みます。旧来の「全 alive 行を削除」設計と異なり
> **複数レプリカでも他 Pod の生きたセッションを巻き込まない**ので、`replicaCount` を増やしても
> 安全です（既定は RPi 想定で 1）。リアクションはルーム終了時に `ReactionStat` へ
> 畳み込みます。
>
> **ルームの寿命**：閉じられずに残ったルームが統計に数えられ続けないよう、CronJob
> `<release>-close-expired-rooms` が毎時 `close_expired_rooms` を走らせ、**作成から 48 時間を
> 超えたルームを在室中でも強制クローズ**します（`room_deleted` を配信）。間隔と閾値は
> `closeExpiredRooms.schedule` / `closeExpiredRooms.maxAgeHours`、止めるなら
> `closeExpiredRooms.enabled=false`。
>
> 完全な水平スケール時の残課題は `consumers.py` の `_pending_room_deletes`（猶予削除を
> プロセスローカルの dict + asyncio.Task で持つ点）のみ。再参加が別ワーカーに着地すると
> 旧ワーカーのタイマーを cancel できませんが、削除前に生存ユーザーを DB で確認するため
> 誤削除には至りません。厳密化するなら猶予を Redis TTL キーへ外出しします（別タスク）。

---

## 3. デプロイ方法

### 3.1 前提（クラスタ運用リポジトリ側・本リポジトリ外）

1. **k3s** を 3 台へ導入（control-plane 1 + worker 2）。
2. **Argo CD** をクラスタへインストール（GitOps の中枢。CNCF Graduated）。
3. **cloudflared** を Deployment で常駐させ、Cloudflare Tunnel を
   `Service: d-party-nginx:80` に向ける。複数ドメイン／他サービスの振り分けは
   cloudflared の ingress 定義（運用リポジトリ）で行う。
4. **機微情報**は SealedSecrets か SOPS で暗号化し、`d-party-secret`（`SECRET_KEY` /
   `POSTGRES_PASSWORD` を含む）として用意。

### 3.2 イメージビルド（クラスタ内ビルド + ローカルレジストリ）

chart の既定は GHCR のイメージ（`ghcr.io/d-party/{backend,frontend}`。`Release` ワークフローが
amd64 / arm64 を push する）です。GHCR を使うならこの節は不要です。

外部レジストリを使わない場合は、backend / frontend イメージを **クラスタ内で ARM64 ネイティブに
ビルド**し、**クラスタ内ローカルレジストリ**へ push できます（QEMU/クロスビルド不要）。

```mermaid
flowchart LR
    subgraph cluster[k3s クラスタ]
        BK[BuildKit Job<br/>moby/buildkit rootless<br/>arm64 ノード] -->|push HTTP/insecure<br/>cluster DNS| REG[(registry:2<br/>ns: registry)]
        REG -->|pull NodePort :30500| CRI[containerd<br/>各ノード]
        CRI --> WL[django / frontend Pod]
    end
    GIT[上流 Git リポジトリ<br/>d-party.git#main] -->|Git context| BK
```

イメージ名は全体で `registry.registry.svc.cluster.local:5000/<name>` に統一します。

- **push 側（クラスタ内）**: BuildKit Job は Pod なので cluster DNS を解決でき、Service の
  ClusterIP へ直接 push します（HTTP / `registry.insecure=true`）。
- **pull 側（ノード containerd）**: ノードは cluster DNS を解決できないため、
  `registries.yaml` で同じイメージ名を NodePort（`http://127.0.0.1:30500`）へミラーします。

#### 手順

```bash
# 1) 共有レジストリを 1 回だけ用意（クラスタ共有基盤。詳細は infra/platform/README.md）
kubectl apply -f infra/platform/registry.yaml

# 2) 全ノードに registries.yaml を配置して k3s を再起動（1 回だけ）
sudo cp infra/platform/k3s-registries.yaml /etc/rancher/k3s/registries.yaml
sudo systemctl restart k3s          # server ノード
sudo systemctl restart k3s-agent    # agent(worker) ノード

# 3) イメージをビルド＆push（リリースのたびに実行。新しい Job が毎回作られる）
kubectl create -f infra/build/buildkit-backend-job.yaml
kubectl create -f infra/build/buildkit-frontend-job.yaml
kubectl -n registry get jobs -w
```

> **frontend の build-arg**: `NEXT_PUBLIC_*` は渡しません（Release ワークフローのイメージと同じ）。
> nginx が frontend と API を同じ origin で出すので、ブラウザは自分の origin へ接続します
> （`frontend/src/infrastructure/env.ts`）。焼き込むとその値に固定され、ドメインを変えても追従しません。

> **ノード前提（rootless ビルド）**: rootless BuildKit は user namespace を使います。
> Ubuntu 24.04 (arm64) では以下をノードで有効化してください。
> ```bash
> sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0
> sudo sysctl -w user.max_user_namespaces=28633   # 0 の場合のみ
> ```
> （恒久化は `/etc/sysctl.d/` に記載）。Raspberry Pi OS では既定で利用可能なことが多いです。

ローカルレジストリのイメージを使うには、`django.image` / `frontend.image` の `repository`
（`registry.registry.svc.cluster.local:5000/backend` など）・`tag`（`latest`）・
`pullPolicy`（`Always`）を values で上書きしてください。

### 3.3 CD（Argo CD / GitOps）

`infra/argocd/application.example.yaml` を雛形に、運用リポジトリへ `Application` を置きます。

```bash
kubectl apply -n argocd -f infra/argocd/application.example.yaml
```

- `source.path = infra/helm/d-party` を指し、`config.MY_DOMAIN` と
  `secret.existingSecret` を values 上書きで注入。
- `syncPolicy.automated`（prune + selfHeal）で Git を真実として自動同期。
- イメージ tag の自動追従が必要なら **argocd-image-updater** を導入し、example の
  annotations で semver 追従させます。annotations を読むのは v0.x 系で、v1.x は CRD 方式です
  （[`argocd/README.md`](argocd/README.md)）。

### 3.4 手元での検証（helm 単体）

```bash
# 構文・テンプレート検証（クラスタ不要）
helm lint   infra/helm/d-party --set secret.existingSecret=d-party-secret
helm template d-party infra/helm/d-party --set secret.existingSecret=d-party-secret | less

# クラスタへ直接入れる場合（GitOps を使わない暫定確認）
helm upgrade --install d-party infra/helm/d-party \
  -n d-party --create-namespace \
  --set config.MY_DOMAIN=d-party.example \
  --set secret.existingSecret=d-party-secret
```

マイグレーションは Helm hook Job（`post-install`/`post-upgrade`）で 1 回だけ自動実行されます。

### 3.5 動作確認

```bash
kubectl -n d-party get pods,svc
kubectl -n d-party port-forward svc/d-party-nginx 8080:80
# http://localhost:8080/         フロント
# http://localhost:8080/api/...  REST API
```

### 3.6 PostgreSQL のメジャー版を上げる

メジャー版のデータ形式には互換が無いので、**新しい版の空のディレクトリで initdb し、dump を
restore する**。PGDATA はボリュームの中の `postgres.dataSubdir`（例 `pgdata19`）なので、
版ごとに名前を変えれば旧版のデータがそのまま残り、切り戻しに使える。
DB が小さい（数十 MB）うちは、`pg_upgrade` より dump / restore の方が速くて確実。

**k3s（Argo CD）**。サービスは数分止まる。`<旧>` / `<新>` は旧版・新版のディレクトリ名。

1. この chart の `postgres.image.tag` と `postgres.dataSubdir` を上げる PR を用意し、CI を通す。
2. Argo CD の自動同期を止めてから PR をマージする（そのままだと、空の新しい DB に
   django がつながり、PostSync の migrate が空のスキーマを作ってしまう）:
   `kubectl -n argocd patch application d-party --type merge -p '{"spec":{"syncPolicy":{"automated":null}}}'`
3. 書き込みを止めて、最後の dump を取る:

   ```bash
   kubectl -n d-party scale deploy/d-party-django --replicas=0
   kubectl -n d-party patch cronjob d-party-close-expired-rooms -p '{"spec":{"suspend":true}}'
   kubectl -n d-party exec d-party-postgres-0 -- sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > d_party.dump
   ```

4. Argo CD で postgres の StatefulSet だけを同期する（hook は走らない）。新しい Pod が空の
   `<新>` で initdb する。
5. restore して統計を取り直す（dump には統計が入らない）:

   ```bash
   kubectl -n d-party exec -i d-party-postgres-0 -- sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner --role="$POSTGRES_USER" --exit-on-error' < d_party.dump
   kubectl -n d-party exec d-party-postgres-0 -- sh -c 'vacuumdb -U "$POSTGRES_USER" -d "$POSTGRES_DB" --analyze-in-stages'
   ```

6. テーブルごとの行数を dump と比べ、`manage.py migrate --check` が通ることを確かめる。
7. 自動同期を戻す（`application.yaml` の `syncPolicy` を当て直す）。django の replicas は
   chart の値に戻り、PostSync の migrate は空振りで終わる。CronJob の `suspend` は chart が
   持たない欄なので server-side apply では戻らない。手で戻す:
   `kubectl -n d-party patch cronjob d-party-close-expired-rooms -p '{"spec":{"suspend":false}}'`
8. 数週間様子を見てから、ボリュームの中の旧版のディレクトリ `<旧>` を消す。

**切り戻し**（7 より前）: StatefulSet の image と PGDATA を旧版に戻し、django を戻す。旧版の
データには触れていない。7 の後は新しい書き込みがあるので、新版から dump して旧版へ restore する。

**手元（docker compose）**: compose のマウント先は版ごとに分ける（16 → 18 で `./postgres/data` から
`./postgres/data18`、18 → 19 で `./postgres/data19`）。手元のデータが要らなければそのまま
`docker compose up -d` で空の DB ができる（README の migrate 手順へ）。持ってくるなら、上げる前の
compose（旧版のイメージ）で `docker compose exec postgres pg_dump -U <user> -d <db> -Fc > d_party.dump` を
取り、上げた後に `docker compose exec -T postgres pg_restore -U <user> -d <db> --no-owner --role=<user> < d_party.dump`。
旧版のディレクトリ（`./postgres/data` · `./postgres/data18`）は不要になったら消してよい。

**19 で気を付けること**（リリースノートの Migration to Version 19 より）: dump は
`standard_conforming_strings = on`（既定）で取ること（off で取った 19 未満の dump は 19 に入らない）。
`max_locks_per_transaction` の既定が 64 → 128、JIT が既定で無効になった。d-party は拡張を使わず
（`plpgsql` のみ）、パスワードは `scram-sha-256` なので、ほかの非互換には当たらない。

### 3.7 同期が失敗して migrate が走らないとき

migrate は PostSync の hook なので、**同期のどこかが失敗すると走らない**。django だけが新しい
イメージになり、新しいマイグレーションのテーブルが無いまま動く。症状は django のログの
`relation "..." does not exist`、admin の 500、CronJob `close-expired-rooms` の Failed。

1. 失敗した理由を見る:

   ```bash
   kubectl -n argocd get application d-party -o jsonpath='{.status.operationState.message}'
   kubectl -n d-party exec deploy/d-party-django -- python manage.py showmigrations
   ```

2. 理由を取り除く。新しいマイグレーションでテーブルを消すことがあるので、先に dump を取る
   （3.6 の 3 の `pg_dump`）。
   - **`ports[1].name: Duplicate value: "http"`**（nginx）: Argo CD 以前に helm で入れた
     `containerPort: 80` が、Argo CD の持ち物でないので server-side apply で消えずに残っている。
     手で 1 本にする（同期までの数十秒、nginx に届かない）:
     `kubectl -n d-party patch deploy d-party-nginx --type=json -p '[{"op":"replace","path":"/spec/template/spec/containers/0/ports","value":[{"name":"http","containerPort":8080,"protocol":"TCP"}]}]'`
   - **`CronJob has not completed its last execution successfully`**: CronJob が migrate 待ちの
     間に失敗して Degraded になり、PostSync の手前で同期が止まる（migrate が無いので CronJob が
     失敗し、CronJob が失敗しているので migrate が走らない）。hook と同じ migrate を手で流し、
     CronJob を 1 回成功させる:

     ```bash
     kubectl -n d-party exec deploy/d-party-django -- python manage.py migrate --noinput
     kubectl -n d-party create job close-expired-rooms-manual --from=cronjob/d-party-close-expired-rooms
     ```

3. 同期し直す（Argo CD の UI の Sync か、
   `kubectl -n argocd patch application d-party --type merge -p '{"operation":{"sync":{}}}'`）。
   `Succeeded` · `Healthy` になり、`manage.py migrate --check` が通ることを確かめる。

---

## 4. 採用コンポーネントとメンテ状況（デファクト確認）

| 用途 | 採用 | デファクト／メンテ状況 |
|---|---|---|
| K8s ディストロ | **k3s** | RPi 定番。CNCF 配下（SUSE/Rancher）、活発 |
| GitOps/CD | **Argo CD** | CNCF *Graduated*、活発 |
| イメージ tag 自動更新（任意） | **argocd-image-updater** | argoproj-labs。注釈方式の v0.x 系を使う |
| 公開／トンネル | **Cloudflare Tunnel (cloudflared)** | Cloudflare 公式、活発 |
| クラスタ内ビルド | **moby/buildkit（rootless）** | Moby/CNCF 系、活発。daemonless で K8s Job 向き |
| ローカルレジストリ | **registry:2（CNCF Distribution）** | CNCF プロジェクト、ARM64 提供、業界標準 |
| DB | **postgres:19（公式）** | Docker 公式、ARM64 提供、長期メンテ |
| キャッシュ/レイヤ | **redis:8.10（公式）** | Docker 公式、ARM64 提供 |
| リバースプロキシ | **nginx:1.31.9（公式）** | Docker 公式 |
| 永続化 | **local-path-provisioner** | k3s 同梱の既定 StorageClass |
| 機微情報 | **SealedSecrets / SOPS**（運用リポジトリ） | 業界標準。Sealed Secrets は Bitnami の方針変更の影響を受けない |

> Bitnami の Helm chart（postgresql/redis 等）は 2025 年のカタログ廃止により
> **意図的に不採用**。公式イメージ + 自前 StatefulSet で代替しています。

---

## 5. Cloudflare Quick Tunnel での検証

Pi 実機や独自ドメインが無くても、**Cloudflare アカウント不要**の
[Quick Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/do-more-with-tunnels/trycloudflare/)
（`cloudflared tunnel --url ...`）で、`https://<random>.trycloudflare.com` を即時発行して
クラスタを外部公開できます。**HTTP/WebSocket とも通る**ので、グレースフル更新や Chrome 拡張
からの接続まで end-to-end で確認できます。

> Quick Tunnel は **検証専用**です（URL がプロセス再起動のたびに変わる／無認証／レート制限）。
> 本番運用では Section 3.1 の Named Tunnel（`cloudflared tunnel create` + DNS route）に切り替えます。

### 5.1 検証フロー

```mermaid
flowchart LR
    DEV[手元 / Chrome 拡張] -- "https/wss" --> CF[Cloudflare エッジ<br/>trycloudflare.com]
    CF == "Quick Tunnel (outbound)" ==> CFD[cloudflared<br/>--url で対象を指定]
    CFD -- "HTTP :80" --> NSVC[Service: d-party-nginx]
    NSVC --> DJ[django / frontend Pod]
```

### 5.2 事前準備（共通）

任意のクラスタ（dev container 上の k3d / minikube、または Pi 実機 k3s）に chart を入れます。

```bash
# クラスタ未構築なら k3d で（dev container でも可）
k3d cluster create d-party --agents 2 \
  --port "80:80@loadbalancer" --port "443:443@loadbalancer"

# d-party Secret（検証用なので平文。本番は SealedSecrets/SOPS）
kubectl create ns d-party
kubectl -n d-party create secret generic d-party-secret \
  --from-literal=SECRET_KEY=dev-only-change-me \
  --from-literal=POSTGRES_PASSWORD=dev-only-change-me

# chart を入れる（Quick Tunnel で外から触るので MY_DOMAIN は仮で OK）
helm upgrade --install d-party infra/helm/d-party \
  -n d-party --create-namespace \
  --set config.MY_DOMAIN=quicktunnel.local \
  --set secret.existingSecret=d-party-secret

kubectl -n d-party rollout status deploy/d-party-nginx
kubectl -n d-party rollout status deploy/d-party-django
```

### 5.3 方法 A: 手元（dev container）から cloudflared を起動【最速】

`cloudflared` は **Dev Container Feature**
（[`ghcr.io/devcontainers-extra/features/cloudflared`](https://github.com/devcontainers-extra/features/tree/main/src/cloudflared)）
で dev container に同梱済みです（`.devcontainer/devcontainer.json` の `features` を参照）。
初回ビルド後は `cloudflared --version` がそのまま使えます。

```bash
cloudflared --version       # Feature により事前インストール済み

# 1) nginx Service を手元へ port-forward（別ターミナル）
kubectl -n d-party port-forward svc/d-party-nginx 8080:80

# 2) Quick Tunnel を起動（さらに別ターミナル）
cloudflared tunnel --url http://localhost:8080
# → 標準出力に「Your quick Tunnel has been created ...
#   https://<random-words>.trycloudflare.com」が表示される
```

> dev container を作り直していない既存環境では、コンテナをリビルド（VS Code の
> `Dev Containers: Rebuild Container`）すると Feature が適用されて `cloudflared` が入ります。
> 手動で入れたい場合のみ、Feature を使わずに `curl -L ... -o /usr/local/bin/cloudflared`
> でも代替可能です。


### 5.4 方法 B: cloudflared を Pod としてクラスタ内に置く【Pi 実機に近い】

`kubectl logs` で URL を回収します。マニフェストは ephemeral 用なので inline で十分です。

```bash
cat <<'EOF' | kubectl apply -f -
apiVersion: v1
kind: Namespace
metadata: { name: cloudflared-quick }
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: cloudflared-quick
  namespace: cloudflared-quick
spec:
  replicas: 1
  selector: { matchLabels: { app: cloudflared-quick } }
  template:
    metadata: { labels: { app: cloudflared-quick } }
    spec:
      containers:
        - name: cloudflared
          image: cloudflare/cloudflared:latest
          args:
            - tunnel
            - --no-autoupdate
            - --url
            - http://d-party-nginx.d-party.svc.cluster.local:80
          resources:
            requests: { cpu: "50m",  memory: "64Mi" }
            limits:   { cpu: "200m", memory: "128Mi" }
EOF

# URL の取り出し（プロセス起動から 5〜10 秒後）
kubectl -n cloudflared-quick logs -l app=cloudflared-quick -f \
  | grep -Eo 'https://[a-z0-9-]+\.trycloudflare\.com' | head -1
```

### 5.5 動作確認シナリオ

`URL=https://<random>.trycloudflare.com` を控えて以下を実施します。

```bash
URL=https://<出力された URL>

# (a) フロント
curl -sI "$URL/" | head -1                      # 200/301 想定
open "$URL/"                                    # ブラウザでランディング表示

# (b) REST API
curl -s  "$URL/api/v1/extension/version/" | jq  # スキーマ通り返るか

# (c) WebSocket（wscat か websocat。dev container に無ければ npx で）
npx -y wscat -c "${URL/https/wss}/anime-store/party/?room_id=test"
# 接続後、streamer/format.py の create_room ペイロードを送って疎通

# (d) 拡張機能から繋ぐ（実ブラウザで体験確認）
#   extension/src/infrastructure/env.ts の接続先を一時的に書き換える:
#     BACKEND_HOST       = "<random>.trycloudflare.com/"
#     BACKEND_PROTOCOL   = "https://"
#     WEBSOCKET_PROTOCOL = "wss://"
#   → ルートで `pnpm --filter d-party-chrome-extension run build`
#   → chrome://extensions で extension/dist/ を再読込
```

### 5.6 グレースフル更新の検証（核心）

Quick Tunnel 越しに WebSocket を張ったまま、django をローリング更新して **新規接続が
途切れないこと・既存接続が 1012 で閉じられ、ルームに入り直せること**を観察します。

```bash
# (1) 並行 N 本の WS を張りっぱなしにする簡易 soak（Python）
python - <<'PY'
import asyncio, json, websockets, os
URL = os.environ["WSS_URL"]  # wss://<random>.trycloudflare.com/anime-store/party/?room_id=soak
async def one(i):
    try:
        async with websockets.connect(URL, ping_interval=20) as ws:
            await ws.send(json.dumps({"action":"ping"}))
            async for msg in ws:
                pass
    except Exception as e:
        print(f"[{i}] closed: {e!r}")
asyncio.run(asyncio.gather(*[one(i) for i in range(20)]))
PY

# (2) 別ターミナルでローリング更新（イメージ tag を上げてもよい）
kubectl -n d-party rollout restart deploy/d-party-django
kubectl -n d-party rollout status  deploy/d-party-django -w

# (3) 観察ポイント
#  - 旧 Pod の preStop が走り、Endpoints から外れる
#    kubectl -n d-party get endpoints d-party-django -w
#  - 新 Pod が Ready になってから旧 Pod が Terminating に入る (maxUnavailable=0)
#  - soak ログに「closed」（1012）が出る。拡張機能は自動再接続しないので、共有リンクから入り直せるか
#  - rollout 完了まで HTTP/API がエラーを返さない（5xx が混じらない）
```

更新中に 5xx を観察するなら別ターミナルで:

```bash
hey -z 60s -c 20 "$URL/api/v1/extension/version/"
# もしくは
while true; do curl -s -o /dev/null -w "%{http_code}\n" "$URL/api/v1/extension/version/"; done
```

### 5.7 後片付け

```bash
# 方法 A: 起動した cloudflared / port-forward プロセスを Ctrl+C
# 方法 B:
kubectl delete ns cloudflared-quick
# クラスタごと落とすなら
k3d cluster delete d-party
```

### 5.8 既知の制約と回避

| 事象 | 原因 | 回避 |
|---|---|---|
| WS が ~100 秒で切れる | Cloudflare のアイドル切断 | クライアントから `ping_interval=20` 等で送信する（拡張機能は自動再接続しない） |
| URL が毎回変わる | Quick Tunnel の仕様 | 検証専用と割り切る。継続利用は Named Tunnel に切替 |
| Chrome 拡張の host_permissions に弾かれる | `manifest.json` の match が `d-party.net` 固定 | 検証時のみ `*://*.trycloudflare.com/*` を追記して再ビルド |
| `502/521` が返る | nginx Pod がまだ Ready でない／Service 名ミス | `kubectl -n d-party get endpoints d-party-nginx` を確認 |
| 拡張の version 判定で弾かれる | API `version/required` を満たさない | `helm upgrade --set config.CHROME_EXTENSION_REQUIRED_VERSION=...` で緩和 |


---

## 6. Argo CD でのローカル GitOps 検証

dev container 上の k3d クラスタに **Argo CD** をインストールし、本 chart を
`Application` として登録して **「git push → 自動 sync → ローリング更新」** の
往復をローカルで検証します。本番（Pi 実機）でも同じ Application 定義をそのまま
使えます。

### 6.1 前提

- セクション 5.2 と同じ手順で k3d クラスタと `d-party` Secret が用意済み
- 後述する Application は GitHub の **feature ブランチ**を参照する想定
  （Argo CD は `repoURL` を pull するため、ローカルファイルは見えない）

### 6.2 Argo CD のインストール

```bash
# 1) Argo CD 本体（official manifest）
kubectl create namespace argocd
kubectl apply -n argocd -f https://raw.githubusercontent.com/argoproj/argo-cd/stable/manifests/install.yaml
kubectl -n argocd rollout status deploy/argocd-server --timeout=5m

# 2) UI を見る場合（任意。CLI でも完結する）
kubectl -n argocd get secret argocd-initial-admin-secret \
  -o jsonpath='{.data.password}' | base64 -d ; echo
kubectl -n argocd port-forward svc/argocd-server 8081:443
# → https://localhost:8081  (user: admin)
```

### 6.3 Application 作成

`infra/argocd/application.example.yaml` を雛形に、ローカル検証用へ調整した
Application を apply します。`feature/...` ブランチを参照、images をローカル
import 済みのタグへ、Ingress は disable（k3d で `--disable=servicelb` 起動の
ため LoadBalancer が割当たらず Argo CD が Unhealthy 扱いになる）に変更します。

```bash
cat <<'YAML' | kubectl apply -f -
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: d-party
  namespace: argocd
spec:
  project: default
  source:
    repoURL: https://github.com/d-party/d-party
    targetRevision: feature/deploy-helm-gitops    # 任意の作業ブランチ
    path: infra/helm/d-party
    helm:
      releaseName: d-party
      valuesObject:
        config:
          MY_DOMAIN: localhost
        secret:
          existingSecret: d-party-secret
        # ローカルビルド済み image を使う場合のみ（k3d image import 済み想定）
        django:
          image:
            repository: d-party/backend
            tag: dev
            pullPolicy: IfNotPresent
        frontend:
          image:
            repository: d-party/frontend
            tag: dev
            pullPolicy: IfNotPresent
  destination:
    server: https://kubernetes.default.svc
    namespace: d-party
  syncPolicy:
    automated:
      prune: true
      selfHeal: true
    syncOptions:
      - CreateNamespace=true
YAML

# 同期状態を監視
watch -n5 "kubectl -n argocd get application d-party \
  -o jsonpath='{.status.sync.status}/{.status.health.status}{\"\\n\"}'"
# 期待: Synced/Healthy
```

### 6.4 GitOps 往復の実証

values を 1 行変えて push し、Argo CD が自動でローリング更新するのを観察します。

```bash
# 1) values 変更 → commit → push
sed -i 's/gunicornWorkers: 3/gunicornWorkers: 4/' infra/helm/d-party/values.yaml
git commit -am "deploy: bump gunicornWorkers 3->4"
git push

# 2) Argo CD に手動 refresh を促す（既定 poll は 3 分）
kubectl -n argocd patch application d-party --type merge \
  -p '{"metadata":{"annotations":{"argocd.argoproj.io/refresh":"normal"}}}'

# 3) Pod が入れ替わるのを観察
kubectl -n d-party get pods -l app.kubernetes.io/component=django -w

# 4) 反映確認（GUNICORN_CMD_ARGS に --workers 4 が入る）
kubectl -n d-party get pod -l app.kubernetes.io/component=django \
  -o jsonpath='{.items[0].spec.containers[0].env[?(@.name=="GUNICORN_CMD_ARGS")].value}{"\n"}'
```

`maxSurge=1 / maxUnavailable=0` と preStop の組み合わせで、HTTP は 0 失敗のまま
新 Pod へ切り替わります（セクション 2 のグレースフル更新と同じ挙動）。

### 6.5 後片付け

```bash
# Application 削除（finalizer で d-party ns のリソースもまとめて prune される）
kubectl -n argocd delete application d-party

# Argo CD ごと落とす場合
kubectl delete ns argocd
```

### 6.6 既知の制約と回避（ローカル特有）

| 事象 | 原因 | 回避 |
|---|---|---|
| `waiting for healthy state of networking.k8s.io/Ingress/d-party` から進まない | k3d を `--disable=servicelb` で起動しているため `LoadBalancer` Service が pending、Ingress に IP が付かず Argo CD が Unhealthy 判定 | `ingress.enabled=false` のまま検証する（HTTP 検証は `kubectl port-forward svc/d-party-nginx 8080:80` で代替）。本番 Pi では `--disable=servicelb` を外す |
| `valuesObject` を patch しても古い render が残り `OutOfSync` が振動する | 進行中の sync 操作が古い snapshot で動いている | `kubectl -n argocd patch application d-party --type merge -p '{"operation":null}'` で in-flight op をクリア → `argocd.argoproj.io/refresh: hard` で再 sync |
| `applicationsets.argoproj.io` CRD 適用時に `Too long: may not be more than 262144 bytes` の警告 | `kubectl apply` の annotation 上限に当たるだけ。`Application` CRD は別物で問題なし | 単一 `Application` 運用では無視可。`ApplicationSet` を使う場合は `kubectl apply --server-side -f ...` |
| `helm uninstall` で Argo CD 管理下の release を消すと再生成される | `syncPolicy.automated.selfHeal: true` のため。意図的に止めるには Application 自体を delete | 一時的に止めたければ `kubectl -n argocd patch application d-party --type merge -p '{"spec":{"syncPolicy":{"automated":null}}}'` |

---

## 7. メンテナンスページ

障害やメンテナンスのときは、Cloudflare や nginx の素のエラーページの代わりに静的ページ
（[`helm/d-party/files/maintenance.html`](helm/d-party/files/maintenance.html)）を 503 で返す。
ページは 1 ファイルで完結させ（外部の CSS・画像を読まない）、helm chart の nginx と
Cloudflare Worker の 2 か所が同じファイルを使う。

| 状況 | 返す層 | 仕組み |
| --- | --- | --- |
| django / frontend が落ちている | nginx | `error_page 502 503 504` |
| 計画メンテナンス | nginx | `nginx.maintenance.enabled=true` |
| nginx・Pi・トンネルごと落ちている | Cloudflare Worker | [`cloudflare/maintenance-worker/`](cloudflare/maintenance-worker/) |

どの場合も `/api/v1/health` は 200 以外になるので、拡張機能は「ルームを作成」ボタンを
無効にする。django が生きていて PostgreSQL か Redis だけ落ちている場合は、django 自身が
`/api/v1/health` に 503 を返す（nginx はそのまま通す）。

### 7.1 計画メンテナンス

```bash
# /healthz と /api/v1/announcements 以外の全リクエストがメンテナンスページ（503）になる
helm upgrade d-party infra/helm/d-party --reuse-values --set nginx.maintenance.enabled=true
helm upgrade d-party infra/helm/d-party --reuse-values --set nginx.maintenance.enabled=false
```

メンテナンス中もアナウンス（`/api/v1/announcements`）は django へ通すので、管理画面で
入れておいたお知らせ（「○時まで作業中です」など）は拡張機能に届く。django ごと止めている
ときはアナウンスも静的ページ（503）になり、拡張機能は「お知らせなし」として扱う。告知を
確実に届けたいなら、メンテナンスに入る前から配信を始めておく。

Argo CD で運用しているなら、運用リポジトリの values で `nginx.maintenance.enabled` を切り替える。

### 7.2 Cloudflare Worker（オリジンに届かないとき）

Cloudflare の Custom Error Pages は有料プランの機能なので、Free プランでは Worker で代用する。
Worker はオリジンの応答が 502 / 504 / 520〜530（530 はトンネル切断の Error 1033）のときだけ
メンテナンスページに差し替え、それ以外と WebSocket はそのまま通す。

```bash
cd infra/cloudflare/maintenance-worker
pnpm dlx wrangler login
pnpm dlx wrangler deploy --env stg          # stg.d-party.net/*
pnpm dlx wrangler deploy --env production   # d-party.net/*
```

デプロイ後に確認すること（まず stg で行う）:

1. 通常時にページ・REST API・WebSocket（ルーム作成と同期）が今まで通り動く。
2. cloudflared を止める（`kubectl scale deploy cloudflared --replicas=0`）と、Error 1033 の
   代わりにメンテナンスページが 503 で返る。
3. Cloudflare ダッシュボードで Worker のルートの失敗時の挙動を **Fail open** にする。
   Free プランは 1 日 10 万リクエストまでで、既定の Fail closed だと上限を超えた時点で
   サイト全体がエラーになる。
4. リクエスト数が上限に近いなら、`d-party.net/_next/static/*` などに「Worker なし」のルートを
   足して静的アセットを Worker の対象から外す。

ページの文面を変えたら、helm のデプロイに加えて Worker も再デプロイする。
