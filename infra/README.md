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
- **クラスタそのものの立ち上げ手順（ノード OS · k3s · 共有 PriorityClass）は
  [`platform/`](platform/README.md) に分離**しています。これは d-party 専用ではなく、
  同居する他サービスにも共通のものです（理想は別リポジトリへ切り出し）。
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
  helm/d-party-backup/       ← PostgreSQL のバックアップ（CronJob · 戻す Job · NetworkPolicy）。別の Application で入れる（§3.8）
    files/                   スクリプト（compose の backup profile と共有）
  platform/                  ← クラスタの立ち上げ手順（d-party 専用ではない。詳細は platform/README.md）
    CLUSTER-BOOTSTRAP.md
  argocd/
    application.example.yaml ← CD の入口サンプル（実体は運用リポジトリへ）
    application-backup.example.yaml ← バックアップの Application のサンプル（§3.8）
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
    DJ --> RD[(redis<br/>Channels レイヤ · 在室情報)]
    NGINX -. initContainer .-> ST[collectstatic→emptyDir]
```

- **postgres / redis は公式イメージ（タグは `values.yaml` の `postgres.image.tag` · `redis.image.tag`）+ 自前 StatefulSet**。
  > Bitnami の Helm chart は採用しません。Bitnami は 2025-08〜09 で公開カタログ
  > (`docker.io/bitnami`) を Legacy 化／削除し、無償の versioned イメージが
  > 廃止されました（出典: bitnami/charts#35164）。公式イメージなら ARM64 提供・
  > 継続メンテが確実です。
- static は **nginx Pod の initContainer**（backend イメージ）で `collectstatic` し、
  同 Pod の emptyDir 経由で配信（クロス Pod のボリューム共有を避ける）。

---

## 2. ローリング更新と WebSocket

同時視聴の在室情報（参加者 · ホスト · 再生中の話）と再生状態は **Redis** に持ちます
（`streamer/presence.py`。PostgreSQL に残るのはルームの行 · 設定 · 統計だけ）。django の Pod を
入れ替えても在室情報は消えません（redis の再起動は救えず、進行中のルームは終わります）。
更新時は「新 Pod を先に Ready にしてから旧 Pod を止める」方式で、新規接続を
受けられない時間を作りません。

**既存の WebSocket は旧 Pod の停止時に切れますが、利用者は同じ参加者として戻ります。**
uvicorn は SIGTERM を受けると開いている WebSocket をすぐに close code `1012`（service restart）で
閉じます。backend は 1012 で切れた参加者をすぐには退室にせず、60 秒（`AWAY_GRACE_SECONDS`）
「離席」として残します（人数 · 一覧 · ホストは変わらない）。拡張機能（`RoomSession`）は「再接続中」を
出して新 Pod へ自動でつなぎ直し、`resume_token` を付けて `join` するので、同じ参加者 · ホスト権限の
まま復帰します。猶予が切れた離席者は、どのワーカーの掃除のタスクでも通常の退室として片付けます
（backend の AGENTS.md「離席と再接続」）。自動で再接続しない旧版の拡張機能の利用者は切断になり、
共有リンクから入り直します（ルームは残っているので同じ URL で入れる）。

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
    Old-->>Cli: WebSocket を 1012 で close（backend は 60 秒「離席」として残す）
    Note over Cli: 「再接続中」を出して自動でつなぎ直す
    Cli->>New: join（resume_token）→ 同じ参加者として復帰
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

> **ghost の後始末**：グレースフル更新では、切れた参加者は離席になり、戻らなければ猶予の後に
> 掃除のタスクが退室にします。ハードクラッシュ（OOM / ノード障害 / SIGKILL）では `disconnect` が
> 走らないので、切れた在室者は Redis に残り、ルームが閉じるとき（遅くとも 24 時間）に消えます。
> alive のまま残ったルームの行は、起動時の `close_active_sessions` が **`updated_at` が 1 日以上前の
> ものだけ**閉じます（`updated_at` は保存時にしか動かないので、「セッションは 1 日以上続かない」ことが
> 前提）。回収したルームのリアクション · エフェクトは、通常の終了と同じく統計
> （`DailyReactionStat` · `DailyEffectStat`）へ足します。**複数レプリカでも他 Pod の生きたセッションを
> 巻き込まない**ので、`replicaCount` を増やしても安全です（既定は RPi 想定で 1）。
>
> **ルームの寿命**：閉じられずに残ったルームが統計に数えられ続けないよう、CronJob
> `<release>-close-expired-rooms` が毎時 `close_expired_rooms` を走らせ、**作成から 24 時間を
> 超えたルームを在室中でも強制クローズ**します（`room_deleted` を配信）。在室情報が消えたルーム
> （redis の再起動の後など）も同じ run で閉じます。間隔と閾値は
> `closeExpiredRooms.schedule` / `closeExpiredRooms.maxAgeHours`、止めるなら
> `closeExpiredRooms.enabled=false`。
>
> 完全な水平スケール時の残課題は `consumers.py` の `_pending_room_deletes`（全員が抜けたルームの
> 猶予つきの削除を、プロセスローカルの dict + asyncio.Task で持つ点）のみ。再参加が別ワーカーに
> 着地すると旧ワーカーのタイマーを cancel できませんが、削除の直前に在室者を Redis で確かめる
> （`repository.close_room_if_empty`）ため誤削除には至りません。厳密化するなら猶予を Redis の
> TTL キーへ外出しします（別タスク）。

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

### 3.2 イメージ

backend / frontend のイメージは GHCR（`ghcr.io/d-party/{backend,frontend}`）から取ります（chart の既定）。
`Release` ワークフローが amd64 / arm64 を版のタグ（`v3.8.1` など）で push し、argocd-image-updater が
values の `tag` を書き換えます（§3.3）。`pullPolicy` は `IfNotPresent` のままにします（タグは変わらないので、
取り直す必要がない）。

> 以前あった「クラスタ内で BuildKit がビルドし、クラスタ内ローカルレジストリへ push する」経路は廃止しました。
> レジストリが認証なしで LAN に開いていたためです。経緯と、戻すときに先に用意するものは
> [`platform/README.md`](platform/README.md)。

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
   バックアップの chart（`helm/d-party-backup`）の `postgres.image.tag` も同じ版にする（pg_dump の版を揃える。
   揃っていないと Infra / CI が落ちる）。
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
7. 自動同期を戻す（運用リポジトリの Application（雛形は `infra/argocd/application.example.yaml`）の
   `syncPolicy` を当て直す）。django の replicas は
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

### 3.8 バックアップ（R2）

本番の postgres の PV は Pi 5 の local-path にあり、ノードの外にあるコピーはこのバックアップだけになる。
CronJob `d-party-backup` が毎日 4:30（JST）に `pg_dump -Fc` を取り、rclone で Cloudflare R2 へ送る。
失うのは最大で 1 日分（WAL アーカイブは扱わない）。

```
Application d-party-backup（chart: infra/helm/d-party-backup。本体の d-party とは別）
  CronJob d-party-backup（毎日 4:30 JST · 非 root）
    initContainer dump    postgres:19（本体と同じ版）  pg_dump -Fc → emptyDir /work/d_party-<UTC>.dump
    container     upload  rclone/rclone                → R2 <bucket>/d-party/postgres/d_party-<UTC>.dump
  NetworkPolicy d-party-backup   本体の postgres への ingress に backup · restore の Pod を足す
```

- **本体とは別の chart · 別の Application にしている。** R2 はたまに失敗する。失敗した CronJob は Argo CD で
  Degraded になるが、それは `d-party-backup` のヘルスにだけ出て、本体の `d-party` の同期 · ヘルス ·
  PostSync の migrate を止めない（同じ Application だと §3.7 と同じく migrate の手前で同期が止まる）。
  本体の chart にはバックアップのものは何も無い。
- 一時的な失敗は中でやり直す。rclone が 1 回の操作を 30 秒おきに 5 回まで（HTTP の要求は 20 回まで）、
  それでも駄目なら Job が Pod ごと 3 回まで（`backoffLimit`）。
- 処理は `helm/d-party-backup/files/` のスクリプト（`dump.sh` · `upload.sh` · 戻すときの `fetch.sh` ·
  `restore.sh`）。compose の backup profile（R2 の代わりに rustfs）が同じファイルを使い、
  Backup / CI が「dump → 送る → 取り出して戻す → 全テーブルの行数が一致」を毎回確かめる。
  Infra / CI は、本体の chart との約束（postgres の Service 名 · ポート · Pod のラベル · パスワードの Secret ·
  イメージ）がずれていないことも確かめる（`infra/scripts/backup-chart-test.sh`）。
- **dump は暗号化しない。** 通信は TLS で、保存時の暗号化は R2 がする。自前の鍵を持つと、なくしたときに
  バックアップを全部戻せなくなるので、持たない。DB に利用者の個人情報はほぼ無い（集計 · お知らせ · 常設ルーム。
  オーナーの鍵は SHA-256 だけ）。R2 のトークンかアカウントが漏れると読まれるのは、管理者のパスワードの
  ハッシュと、管理画面へのログイン試行の記録（django-axes の IP · ユーザー名）。
  - 管理画面のセッション（`django_session`）の中身だけは dump に入れない（`dump.sh` の
    `--exclude-table-data`）。漏れると、有効期限までそのまま管理画面に入れるため。戻した後は
    ログインし直す。
  - DB に機微なものを足すときは、同じように dump から外すか、暗号化を入れ直す。
- R2 での名前は `d_party-<UTC の日時>.dump`（日付で一覧でき、ライフサイクルルールが効く）。
- 本番だけの値（endpoint · bucket · Secret）は chart に書かず、Application の `valuesObject` と手で作る
  Secret で渡す。どれかが空なら render が止まる。

#### R2 の準備（ユーザーの手作業）

Cloudflare のダッシュボードの R2 で行う。

1. **バケットを作る**（例 `d-party-backup`）。公開アクセスは無効のまま。
2. **API トークンを作る**（R2 → Manage API tokens → Create API token）。権限は
   **Object Read & Write**、対象のバケットは **このバケットだけ**（Specify bucket(s)）。表示される
   **Access Key ID** · **Secret Access Key** は二度と表示されないので控える。S3 の endpoint は
   `https://<アカウント ID>.r2.cloudflarestorage.com`（jurisdiction 付きのバケットは `.eu.` などが入る）。
   トークンはバケットを作れないので、スクリプトはバケットを確かめない（`no_check_bucket`）。
3. **ライフサイクルルール**（バケットの Settings → Object Lifecycle Rules → Add rule）: prefix
   `d-party/postgres/`、30 日たったオブジェクトを消す。消えるのは期限からおおむね 24 時間以内。
4. **バケットロック**（Settings → Bucket lock rules → Add rule）: prefix `d-party/postgres/`、
   保持は 7 日（Age）。トークンが漏れても、直近 7 日のバックアップは消せも上書きもできない。
   ロックはライフサイクルルールより強いので、30 日のルールとぶつからない（ロックを短くしておく）。
   ロックのルールがある間はバケットを空にできない。

#### Secret

R2 のトークンを Secret `d-party-backup` に入れる。クラスタが丸ごと失われたときに戻すには、R2 の
アカウント ID · バケット名と、そのバケットを読めるトークン（作り直してよい）があればよい。

```bash
# 引数に書くとシェルの履歴に残るので、read で受ける。
read -r S3_ACCESS_KEY_ID; read -rs S3_SECRET_ACCESS_KEY
kubectl -n d-party create secret generic d-party-backup \
  --from-literal=S3_ACCESS_KEY_ID="$S3_ACCESS_KEY_ID" \
  --from-literal=S3_SECRET_ACCESS_KEY="$S3_SECRET_ACCESS_KEY"
unset S3_ACCESS_KEY_ID S3_SECRET_ACCESS_KEY
```

`d-party-secret` を SealedSecrets / SOPS で管理しているなら、同じ方法で作ってよい（キーは上の 2 つ）。

#### 本番で有効にする

運用リポジトリに 2 つ目の Application `d-party-backup` を置く。雛形は
[`argocd/application-backup.example.yaml`](argocd/application-backup.example.yaml)。`valuesObject` に
本番の値を入れる（provider `Cloudflare` · region `auto` · prefix `d-party/postgres`、接続先の
`d-party-postgres` とパスワードの `d-party-secret` は chart の既定のまま）:

```yaml
      valuesObject:
        s3:
          endpoint: https://<アカウント ID>.r2.cloudflarestorage.com
          bucket: d-party-backup
        existingSecret: d-party-backup
```

同期すると、CronJob `d-party-backup`、スクリプトの ConfigMap、postgres へ通す NetworkPolicy ができる。
本体の `d-party` には何も足されない。本体の release 名や `networkPolicy.enabled` を変えているなら、
`d-party-backup` の values（`postgres.*` · `networkPolicy.enabled`）も合わせる。

#### 手で 1 回走らせて確かめる

```bash
kubectl -n d-party create job backup-manual --from=cronjob/d-party-backup
kubectl -n d-party wait --for=condition=complete job/backup-manual --timeout=30m
kubectl -n d-party logs job/backup-manual --all-containers --prefix
# dump: d_party-20261213T193000Z.dump (… bytes, … entries)
# uploaded: d_party-20261213T193000Z.dump
kubectl -n d-party delete job backup-manual
```

R2 のバケットに `d-party/postgres/d_party-<UTC の日時>.dump` ができていれば終わり。その後の回は
`kubectl -n argocd get application d-party-backup`（失敗した回があれば Degraded）、
`kubectl -n d-party get cronjob d-party-backup`（LAST SCHEDULE）と `kubectl -n d-party get jobs` で見る。
dump.sh は postgres に届くまで最長 60 秒待つ（k3s の NetworkPolicy は、起動したばかりの Pod の通信を
許可が反映されるまで数秒拒む）。

#### R2 から戻す

戻す Job（`helm/d-party-backup/templates/restore-job.yaml`）は、`d-party-backup` の Application の values の
まま `helm template` で描いて作る。initContainer が R2 から取り出し（`fetch.sh`）、postgres の
イメージが **別の DB `d_party_restore`** へ戻す（`restore.sh`）。戻した後に DB の名前を入れ替えるので、
今の DB は `d_party_old` として残り、切り戻せる。戻す先にテーブルなどがあれば restore.sh は止まる（上書きしない）。

**ノードごと失ったとき**は、先にクラスタと Argo CD を作り直し（運用リポジトリ）、`d-party-secret` と
`d-party-backup`（トークンは作り直してよい）を作って、`d-party` と
`d-party-backup` を同期する。空の `d_party` に migrate がスキーマを作った状態から、下の手順で同じように戻す
（入れ替えで退く `d_party_old` は空なので消してよい）。

1. 本体の自動同期を止め、書き込みを止める（§3.6 の 2 · 3 と同じ）。バックアップも止める:

   ```bash
   kubectl -n argocd patch application d-party --type merge -p '{"spec":{"syncPolicy":{"automated":null}}}'
   kubectl -n argocd patch application d-party-backup --type merge -p '{"spec":{"syncPolicy":{"automated":null}}}'
   kubectl -n d-party scale deploy/d-party-django --replicas=0
   kubectl -n d-party patch cronjob d-party-close-expired-rooms -p '{"spec":{"suspend":true}}'
   kubectl -n d-party patch cronjob d-party-backup -p '{"spec":{"suspend":true}}'
   ```

2. 戻す Job を作る。この chart（main）を手元に用意して:

   ```bash
   kubectl -n argocd get application d-party-backup -o jsonpath='{.spec.source.helm.valuesObject}' > d-party-backup-values.json
   helm template d-party-backup infra/helm/d-party-backup -n d-party -f d-party-backup-values.json \
     --set restore.enabled=true \
     --show-only templates/restore-job.yaml | kubectl -n d-party create -f -
   # 最新ではない日を戻すなら: --set restore.file=d_party-20261213T193000Z.dump（R2 での名前）
   kubectl -n d-party get jobs -l app.kubernetes.io/component=postgres-restore
   kubectl -n d-party logs -f job/<作られた Job の名前> --all-containers --prefix
   ```

   ログの最後に、戻した DB のテーブルごとの行数が出る（統計も取り直し済み）。Job は 1 日後に消える。

3. DB の名前を入れ替える（django を止めているので、`d_party` につないでいるものは無い）:

   ```bash
   kubectl -n d-party exec d-party-postgres-0 -- sh -c 'psql -U "$POSTGRES_USER" -d postgres -v ON_ERROR_STOP=1 \
     -c "ALTER DATABASE \"$POSTGRES_DB\" RENAME TO \"${POSTGRES_DB}_old\"" \
     -c "ALTER DATABASE \"${POSTGRES_DB}_restore\" RENAME TO \"$POSTGRES_DB\""'
   ```

4. 自動同期を戻す（両方の Application の `syncPolicy` を当て直す）。django の replicas は chart の値に戻り、
   PostSync の migrate が、dump より新しいマイグレーションがあれば当てる。CronJob の `suspend` は手で戻す
   （§3.6 の 7 と同じ理由）:

   ```bash
   kubectl -n d-party patch cronjob d-party-close-expired-rooms -p '{"spec":{"suspend":false}}'
   kubectl -n d-party patch cronjob d-party-backup -p '{"spec":{"suspend":false}}'
   kubectl -n d-party exec deploy/d-party-django -- python manage.py migrate --check
   ```

5. 様子を見てから `d_party_old` を消す:
   `kubectl -n d-party exec d-party-postgres-0 -- sh -c 'dropdb -U "$POSTGRES_USER" "${POSTGRES_DB}_old"'`

**切り戻し**（4 より前）: 3 の入れ替えを逆に当てる（`d_party` → `d_party_restore`、`d_party_old` → `d_party`）。

**クラスタを使わずに取り出す**（クラスタが無いとき · トークンで読めることの確かめ）: 同じ `fetch.sh` を
rclone のイメージで手元から回すと、`<置き場>` に dump ができる。使い終わったら消す。
R2 のダッシュボードからダウンロードしても同じファイルが取れる。
戻すのは §3.6 の 5 の `pg_restore`（`kubectl exec -i ... < <置き場>/d_party-<UTC>.dump`）と同じ。

```bash
read -r S3_ACCESS_KEY_ID; read -rs S3_SECRET_ACCESS_KEY
export S3_ACCESS_KEY_ID S3_SECRET_ACCESS_KEY
docker run --rm -v "$PWD/infra/helm/d-party-backup/files:/backup:ro" -v "<置き場>:/work" \
  -e BACKUP_WORK_DIR=/work -e POSTGRES_DB=d_party -e BACKUP_RESTORE_FILE=latest \
  -e BACKUP_S3_PROVIDER=Cloudflare -e BACKUP_S3_ENDPOINT=https://<アカウント ID>.r2.cloudflarestorage.com \
  -e BACKUP_S3_REGION=auto -e BACKUP_S3_BUCKET=d-party-backup -e BACKUP_S3_PREFIX=d-party/postgres \
  -e S3_ACCESS_KEY_ID -e S3_SECRET_ACCESS_KEY \
  --entrypoint sh rclone/rclone:1.76.1 /backup/fetch.sh
```

**手元（docker compose）**: `docker compose --profile backup up --exit-code-from backup-upload backup-upload`
で開発の DB を rustfs へ送り、`... up --exit-code-from backup-restore backup-restore` で `d_party_restore` へ
戻す（`compose.yml` の冒頭）。戻せることのテストは `infra/scripts/backup-restore-test.sh`。

---

## 4. 採用コンポーネントとメンテ状況（デファクト確認）

| 用途 | 採用 | デファクト／メンテ状況 |
|---|---|---|
| K8s ディストロ | **k3s** | RPi 定番。CNCF 配下（SUSE/Rancher）、活発 |
| GitOps/CD | **Argo CD** | CNCF *Graduated*、活発 |
| イメージ tag 自動更新（任意） | **argocd-image-updater** | argoproj-labs。注釈方式の v0.x 系を使う |
| 公開／トンネル | **Cloudflare Tunnel (cloudflared)** | Cloudflare 公式、活発 |
| DB | **postgres（公式）** | Docker 公式、ARM64 提供、長期メンテ |
| キャッシュ/レイヤ | **redis（公式）** | Docker 公式、ARM64 提供 |
| リバースプロキシ | **nginx（公式）** | Docker 公式 |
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
#  - soak ログに「closed」（1012）が出る（この素のクライアントはつなぎ直さない）。拡張機能で
#    確かめるなら、「再接続中」の後に同じ参加者のまま戻るか（60 秒の離席の猶予の中で）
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
| WS が ~100 秒で切れる | Cloudflare のアイドル切断 | クライアントから `ping_interval=20` 等で送信する（拡張機能は切れても自動でつなぎ直す） |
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
