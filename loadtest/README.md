# loadtest — d-party 負荷試験（k6 / WebSocket 同時視聴）

dアニメストア・DMM TV の同時視聴サービスの **WebSocket（Channels）同期** を主対象とした負荷試験。
スタック全体（nginx → django → Redis channel layer / PostgreSQL）を、本番に近い経路で叩く。

> この負荷試験は `backend/` ではなく**ルート直下**に置く
> （オーケストレーション層の関心事のため）。詳細は [`../AGENTS.md`](../AGENTS.md)。

## 何を測るか

このサービスの負荷の本質は **ブロードキャスト増幅**: 1 ルームに N 人いると、誰か 1 人の
`video_operation` / `reaction` が `group_send` で N-1 接続へ配信される（O(N) ファンアウト）。
単発 RPS ではなく「多接続の常時接続下でブロードキャストが捌けるか」が主眼。

- **モデル**: 1 VU = 1 ルーム。VU 内で host 1 + guest (`ROOM_SIZE`-1) を張る。
  同時ルーム数 = `VUS`、総接続数 = `VUS × ROOM_SIZE`。
- **シナリオ**（`LOADTEST_SCENARIO` で切替。既定 `ws_party.js`）:
  - [`scenarios/ws_party.js`](scenarios/ws_party.js)（既定）: `create` → guest が `join` → 各参加者が
    `video_operation`(ping)/`reaction` を生成 → `leave`。全員が送信元。
    ping は止めたルームを毎回ちがう位置へ動かす `seek`。再生状態が変わるので全員へ配られる
    （今の位置と同じ seek は配られない）。
  - [`scenarios/ws_oneway.js`](scenarios/ws_oneway.js): 一方通行(アクセラレーター)モード。host が
    詳細設定で `update_setting(one_way)` を送り、host のみが `video_operation` を配信、guest の操作は
    サーバでブロックされる。**配信者 1 + 視聴者多数**の配信型ルームの負荷プロファイル（送信元は host のみ）。
    非オーナー操作が確実にブロックされること（`one_way_enforced`。host へ届かず、送った viewer へ返る
    `op_result` が `one_way` で断られる）も併せて検証する。
  - [`scenarios/ws_timer.js`](scenarios/ws_timer.js): タイマー（観覧専用）。host のみが `video_operation`
    を配信し、`spectate` で参加した観覧者（在室者にならない読み取り専用）へ配信増幅する。
    **配信者 1 + タイマー視聴者多数**の負荷プロファイル。`spectate_success` で受理を検証。
  - プロトコルは [`backend/streamer/consumers.py`](../backend/streamer/consumers.py) の `@action` に対応。

## 主なメトリクス / しきい値

| メトリクス | 意味 |
| --- | --- |
| `broadcast_latency` | 操作送信→他参加者受信の end-to-end 遅延（ping の `option.src` に送信時刻を埋めて実測） |
| `ws_connect_time` | WS 接続確立時間 |
| `create_time` / `join_time` | ルーム作成 / 参加の応答時間 |
| `room_setup_success` | create＋全員 join まで到達できた割合 |
| `broadcast_received` | 受信したブロードキャスト ping の総数（0 なら失敗。`broadcast_latency` は空でも通るため） |
| `ws_errors` | 接続/プロトコルエラー数 |

しきい値は [`scenarios/ws_party.js`](scenarios/ws_party.js) の `options.thresholds`。スケール試験では緩める。

## 使い方

```bash
# リポジトリルートで。まずスタックを起動（dev 既定）
docker compose up -d

# スモーク（1 ルーム×3 人、30s）
docker compose -f compose.yml -f compose.override.yml \
  -f compose.loadtest.yml --profile loadtest run --rm k6

# スケール例（20 ルーム×5 人 = 100 接続、2 分）
LOADTEST_VUS=20 LOADTEST_ROOM_SIZE=5 LOADTEST_DURATION=2m \
  docker compose -f compose.yml -f compose.override.yml \
  -f compose.loadtest.yml --profile loadtest run --rm k6

# シナリオ切替（一方通行モード: 配信者 1 + 視聴者 3）
LOADTEST_SCENARIO=ws_oneway.js LOADTEST_ROOM_SIZE=4 \
  docker compose -f compose.yml -f compose.override.yml \
  -f compose.loadtest.yml --profile loadtest run --rm k6

# シナリオ切替（タイマー: 配信者 1 + 観覧者 3）
LOADTEST_SCENARIO=ws_timer.js LOADTEST_ROOM_SIZE=4 \
  docker compose -f compose.yml -f compose.override.yml \
  -f compose.loadtest.yml --profile loadtest run --rm k6
```

サマリは `loadtest/results/summary.json` に出力される（`results/` は gitignore）。

### パラメータ（`LOADTEST_*` env）

| env | 既定 | 意味 |
| --- | --- | --- |
| `LOADTEST_TARGET` | `ws://nginx/anime-store/party/` | 接続先。nginx を介さず叩くなら `ws://django:8000/anime-store/party/` |
| `LOADTEST_VUS` | `1` | 同時ルーム数 |
| `LOADTEST_ROOM_SIZE` | `3` | 1 ルームの参加者数（host 含む） |
| `LOADTEST_DURATION` | `30s` | 試験全体の長さ |
| `LOADTEST_PING_INTERVAL_MS` | `1000` | 各参加者の video_operation（ping の seek）間隔 |
| `LOADTEST_REACTION_INTERVAL_MS` | `1500` | reaction 間隔 |
| `LOADTEST_ROOM_LOAD_MS` | `8000` | 1 ルームの負荷フェーズ長 |
| `LOADTEST_ORIGIN` | （空） | ハンドシェイクの `Origin`。`DEBUG=0` のスタックを叩くときに `https://<D_ANIME_STORE_DOMAIN>` を渡す |

## 既知の注意点（コードベース由来）

- ping は再生状態を変える操作なので、1 回ごとに Redis の再生状態を WATCH して書き（`rev` が進む）、
  同じルームの ping どうしはぶつかってやり直す。全員が 1 秒ごとにシークするのは実際の使われ方より重い。
  `create` には `option` を付ける（無いと状態の無いルームになり、ゲストの ping は断られて配られない）。
- `consumers.py` の `_pending_room_deletes` はプロセスごとの dict + asyncio.Task で、本番の gunicorn は複数
  ワーカー（Helm 既定 3）で動く。再参加が別ワーカーに着地すると猶予削除を cancel できないが、
  削除の直前に生存ユーザーを DB で確かめるので誤削除にはならない。プロセスが落ちると予約は消え、
  そのルームは alive のまま残る。
  なお compose の dev スタック（`DEBUG=1`）は uvicorn の 1 プロセス（`d_party/devserver.py`）なので、本番の複数ワーカー構成とは異なる。
- 既定 `TARGET` は nginx 経由のため、`docker compose up -d` で nginx が healthy になっている必要がある
  （nginx は frontend の healthy を待つ。frontend を避けたい場合は `TARGET` を django 直叩きにする）。
- `OriginValidator` は dev（`DEBUG=1`）では全 Origin 許可。本番相当の検証時は `D_ANIME_STORE_DOMAIN` の
  Origin ヘッダ付与が必要になる点に注意。
- backend は接続とルームの数に上限を持つ（`backend/streamer/consumers.py` の頭の定数。env では変えられない）。
  - 1 worker の接続は `MAX_CONNECTIONS_PER_WORKER`（500）まで。dev は 1 プロセスなので、スタック全体で 500 接続が
    上限になる。超えた分はハンドシェイクが 403 で断られ、`ws_errors` と `room_setup_success` に出る。
  - 1 ルームは `MAX_ROOM_MEMBERS`（200）人まで。超えた `join` には `failed_join` が返り、`waitFor(join)` の
    タイムアウトとして見える（`LOADTEST_ROOM_SIZE` は 200 以下にする）。
  - ルームにいない接続は `IDLE_TIMEOUT_SECONDS`（30 秒）で閉じられる。つないだらすぐに `create` / `join` /
    `spectate` を送る。
  - `CF-Connecting-IP` を付けた接続は、接続元ごとにルームの作成が 1 時間に `ROOM_CREATION_LIMIT`（30）回まで。
    k6 は付けないので数えられない（nginx の訪問者ごとの上限も同じ）。
  - これを超える規模を測るときは、試験の間だけ定数を上げる（上限そのものを測ることにならないように）。
