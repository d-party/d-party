# AGENTS.md — loadtest

k6 で nginx → django → Redis / PostgreSQL の組み上がったスタックを叩き、WebSocket の
同時視聴同期を測る。使い方とメトリクスは [README.md](README.md)。

```
lib/protocol.js        送信メッセージ（action / request_id）の組み立てと遅延計測の埋め込み
lib/participant.js     1 WS 接続を Promise で扱う（connect / waitFor(action)）
lib/scenario.js        シナリオ共通の設定（env）・メトリクス・タイマー（every / delay）
scenarios/ws_party.js  1 VU = 1 ルーム。create → join → video / reaction → leave
scenarios/ws_oneway.js 一方通行モード。host だけが配信し、非オーナーの操作はブロックされる
scenarios/ws_timer.js  タイマー。host だけが配信し、spectate 参加者へ配信する
results/               k6 のサマリ出力（gitignore）
```

- 測るのは単発 RPS ではなく、多接続を張ったままのブロードキャストの捌き。
- ルートに置くのは、対象が compose・nginx・env を含むスタック全体だから。
- メッセージの形は `backend/streamer/consumers.py` の `@action` に合わせる。
- `create` には `option`（作った人のプレイヤーの状態）を付ける。無いと状態の無いルームになり、
  ゲストの操作（ping）は `no_state` で断られて配られない。ルームは止めた状態の 0 秒から始める。
- 遅延を測る ping は `seek` の `video_operation`（`base_rev: 0` と `op_id` を付ける）で、止めたルームを
  毎回ちがう位置へ動かす。再生状態が変わる（`rev` が進む）ので送信元以外の全員へ配られ、配る
  `option` が送った `src`（送信時刻）を引き継ぐ。今の位置と同じ seek は配られない（noop）ので、
  位置は VU の中で重ねない。seek は `base_rev` を見ない（古くても断られない）。送信元へ返る
  `op_result` は読み捨てる（`ws_oneway.js` だけ、一方通行で断られたことの確かめに使う）。
  1 回ごとに Redis の再生状態を WATCH して書くので、同じルームの ping どうしはぶつかってやり直す
  （1 人が 1 秒ごとにシークするのは、実際の使われ方より重い）。
- ping が 1 つも配られないと `broadcast_latency` は空のまま閾値を通る。`broadcast_received` の
  `count>0` で、配られたことも見る。
- `consumers.py` の猶予削除の予約はプロセスごとに持つ。gunicorn が複数ワーカーだと再参加が
  別ワーカーに着くと cancel できないが、削除前に DB で生存ユーザーを確かめるので誤削除はしない。
- backend の上限（1 worker 500 接続 · 1 ルーム 200 人 · ルームにいない接続は 30 秒で閉じる）に掛かる規模では、
  失敗が上限によるものになる（dev は 1 プロセスなので 500 接続がスタック全体の上限）。README の「既知の注意点」。

```bash
docker compose up -d
docker compose -f compose.yml -f compose.override.yml \
  -f compose.loadtest.yml --profile loadtest run --rm k6

LOADTEST_VUS=20 LOADTEST_ROOM_SIZE=5 LOADTEST_DURATION=2m docker compose ... run --rm k6

docker run --rm -v "$PWD/loadtest:/loadtest" -w /loadtest \
  grafana/k6:2.4.0 inspect /loadtest/scenarios/ws_party.js
```
