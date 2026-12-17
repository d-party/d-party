# AGENTS.md — backend

Django バックエンド。中心は WebSocket（Channels）によるルーム内の再生同期で、ほかに
REST API（統計・拡張機能のバージョン確認・ルームの取得）と管理画面を持つ。
公開ページは `../frontend` が持ち、nginx が `/api`・`/admin`・`/anime-store/party/`・`/dmm-tv/party/` だけを
Django へ振り分ける。

| 項目 | 採用 |
| --- | --- |
| 言語 / 依存管理 | Python 3.15 / uv（`pyproject.toml` · `uv.lock`） |
| フレームワーク | Django 6 · Channels 4（WebSocket は `AsyncJsonWebsocketConsumer` に自前の action の振り分け）· DRF（REST API だけ。スキーマは drf-spectacular） |
| ASGI | 本番 gunicorn + uvicorn-worker / dev（`DEBUG=1`）uvicorn の reload（`d_party/devserver.py`） |
| DB / レイヤ | PostgreSQL 19 / Redis 8（Channels レイヤ `channels-redis` · キャッシュ · 在室情報） |
| Lint・型 | ruff（format · lint · import 順序 · SAST · 複雑度）/ mypy（django-stubs · drf-stubs） |
| テスト | pytest（pytest-django · pytest-asyncio · factory-boy · pytest-cov · fakeredis） |

```
d_party/        settings.py · asgi.py（ProtocolTypeRouter / OriginValidator）· urls.py
                · workers.py（gunicorn の worker。WebSocket の 1 メッセージの上限）
                · logs.py（ログの形。settings.LOGGING と gunicorn の logconfig_dict の元）
                · devserver.py（dev のサーバー。本番と同じ uvicorn・lifespan・WS の上限で、保存したら読み直す）
streamer/       同時視聴のコア
  consumers.py    BasePartyConsumer（create / join / leave / video_operation / reaction …）と、
                  モデル一式（Service）だけを差し替える AnimePartyConsumer / DmmPartyConsumer
  format.py       pydantic のメッセージ定義（公開プロトコル。受信の検証と送信の形）
  repository.py   consumer が await で呼ぶ永続化（ルームと設定は PostgreSQL、在室者は presence.py）
  playback.py     再生状態（タイムライン）の規則。届いた操作を今の状態へ当てた結果を決める純粋な関数（I/O を持たない）
  testdata/       playback.py の入出力例（`playback_cases.json`）。拡張機能のテスト（偽のサーバー）も同じ例で確かめる
  presence.py     在室情報（参加者 · ホスト）· 再生状態 · ルームごとのリアクション数 · エフェクト数。Redis（DB 2）にだけ持つ
  throttle.py     action ごとの流量の上限（接続ごとのトークンバケット）
  reactions.py    リアクションとエフェクトの集計（ルーム終了時に DailyReactionStat · DailyEffectStat へ加算 · 全サービス合算の種別ごとの累計）
  entries.py      入室数の集計（入室のたびに HourlyEntryStat へ加算 · 全サービス合算の読み出し ·
                  閉じたルームの延べ人数を RoomEntryStat へ）
  models.py       全サービス共通のテーブル（Room / DailyReactionStat / DailyEffectStat / HourlyEntryStat。`service` 列で分ける）
                  · RoomEntryStat（閉じたルームの延べ人数。ルームと 1 対 1）
                  · FixedRoom / FixedRoomHistory（常設ルームとその視聴の履歴）
                  · サービスの組（ANIME_STORE / DMM_TV。`part_id` と `Room.meta` の変換を持つ）
  fixed_rooms.py  常設ルームの操作（作る · 読み込む · しおり · 履歴 · 続きから · オーナーの鍵 · 今の状態）。REST API と repository から呼ぶ同期の関数
  notify.py       接続の外からルームの接続へ `room_deleted` を配る（チャンネルレイヤ越し）
  closing.py      接続の外（REST API · 管理画面 · 管理コマンド）からルームを閉じる（閉じる · `room_closed` を記録 · 知らせる）。常設ルームの削除もここ
  codes.py        共有 URL に載せるコード（ルームは base62 の 11 文字、常設ルームは 12 文字。`secrets` で作る）
  mixins.py       LogicalDeletionMixin（論理削除）
  fields.py       EncryptedCharField（Fernet）。以前のマイグレーションが参照するだけで、今のモデルは使わない
  signals.py      管理画面のアカウントまわりの監査ログ（パスキーの登録・削除）
  management/commands/close_active_sessions.py   起動時の ghost 回収
  management/commands/close_expired_rooms.py     24 時間を超えたルーム · 在室情報が消えたルーム · 誰も入らなかった常設ルームの集まりの強制クローズ（cron）
announcements/  拡張機能に出す短いお知らせ（announcements テーブル · 管理画面）
api/            DRF（統計 · バージョン確認 · ルームの取得 · 配信中のアナウンス · 常設ルーム（`fixed_room_views.py`））
templates/admin/ 管理画面トップ（Unfold ダッシュボード。`d_party/dashboard.py` が KPI と、リアクション · エフェクトの
                種類ごとの累計（全サービス · 全期間。終わったルームの分）を載せる。「アクティブなルーム」には
                常設ルームの集まりの数も出す。常設ルームの表が無い（migrate の前）ときは出さずに開く）
                · ログイン画面とパスキー一覧への差し込み
entrypoint.sh   close_active_sessions → devserver（DEBUG=1）/ gunicorn
conftest.py     テストでは InMemoryChannelLayer と、在室情報用の偽の Redis（fakeredis）を使う
```

compose・nginx・env はルートが持ち、`backend/` は build context として参照される。
ホストの解決先は env（`DATABASE_HOST` · `REDIS_HOST` など）で差し替える。
env を読むのは `settings.py` だけにし、ほかは `django.conf.settings` から参照する。
任意の env は `STATS_CACHE_SECONDS`（統計 API のキャッシュ秒数。既定 300）と
`DMM_TV_DOMAIN`（ルームの取得が返す DMM TV の再生ページのドメインで、WebSocket の Origin の許可にも使う。既定 `tv.dmm.com`）と
`LOG_LEVEL`（ログの閾値。`logging` のレベル名。既定 `INFO`）と
`DJANGO_INTERNAL_HOST`（クラスタ内から Django を直接呼ぶときのホスト名で、`ALLOWED_HOSTS` に入る。
frontend の SSR が `BACKEND_INTERNAL_ORIGIN` で使う。既定は compose のサービス名 `django`、k3s では
Helm が Service 名 `<release>-django` を渡す）。
`CHROME_EXTENSION_REQUIRED_VERSION` には既定値を持たせない（無いと起動しない）。

## ログ

- 形は `d_party/logs.py` の 1 か所で決め、`settings.LOGGING` と `gunicorn.conf.py` の
  `logconfig_dict` がそこから組み立てる。本番（`DEBUG=0`）は 1 行 1 JSON を stdout へ
  （`time`（UTC）· `level` · `logger` · `message` · `pid`。例外は `exception`）、dev は
  テキスト。`kubectl logs` / `docker compose logs django` でそのまま読む。
- root に 1 本のハンドラを付けて全部そこへ流す。Django の既定（本番で `ADMINS` へメール）は
  使わない。HTTP のアクセスログは nginx が持つので、gunicorn / uvicorn のアクセスログは出さない
  （dev の `devserver.py` も）。
- 構造化したい値は `extra={"room_id": ...}` で渡す（JSON のトップレベルのキーになる）。
  メッセージに f-string で埋め込まない。`print` は使わない（ruff の `T20`）。
- ユーザーの入力（ユーザー名 · フレームの中身）や IP はログに書かない。
- WebSocket は入退室などの節目だけを INFO で記録し、`extra` の `event` で引けるようにする
  （`consumers.py`）。`room_created`（常設ルームの集まりなら `fixed_room` が真）· `user_joined` · `join_failed`（満員なら
  `reason` が `full`）· `spectator_joined` ·
  `spectate_failed` · `user_left`（`is_host` · `remaining` · `close_code`。離席のまま猶予が切れたときは
  `reason` が `away_expired`）· `user_away`（`close_code`）· `user_resumed` · `spectator_left` ·
  `host_changed` · `room_setting_updated`（`setting`）· `room_closed`（`reason` は
  `host_delete` / `owner_left` / `empty` / `presence_lost` / `replaced`（常設ルームに別の作品が読み込まれた）/
  `create_failed`（作った人が在室者になれなかった）。
  管理コマンドが閉じたものは `stale` / `expired` / `presence_lost` / `unused`（常設ルームの「続きから」で作ったのに誰も
  入らなかった）、常設ルームの削除（REST API · 管理画面）で閉じたものは `fixed_room_deleted`、URL の再発行で閉じたものは
  `fixed_room_rotated`）·
  常設ルームの `fixed_room_created` · `fixed_room_deleted` · `fixed_room_resumed` · `fixed_room_load_failed`（`fixed_room_id`。
  常設ルームのコードは出さない）· `fixed_room_fold_failed` · `fixed_room_follow_failed` · `fixed_room_lookup_failed`（ERROR）·
  `room_close_failed`（ERROR。URL の再発行 · 常設ルームの削除で集まりを閉じられなかったときも。そのときは `reason` が
  `fixed_room_rotated` / `fixed_room_deleted`）· `room_notify_failed`（ERROR。閉じた後の `room_deleted` を配れなかった ·
  自分への知らせを積めなかった）· `away_sweep_failed`（ERROR）· `action_throttled`（WARNING · `action`。
  流量の上限で捨てた接続と action の組ごとに 1 回だけ）· `unknown_envelope`（WARNING · `envelope`。
  受け口の無い型のグループ配信を捨てた接続と型の組ごとに 1 回だけ。デプロイの途中は新旧の Pod が同じ
  グループにいて、片方の版にしか無い型が届く。Channels の既定では接続が後始末なしに落ちるので、
  `BasePartyConsumer.dispatch` で捨てる）· `connection_refused`（WARNING · `limit`。worker の接続の上限で断った。
  1 分に 1 回まで）· `idle_connection_closed`（ルームにいないまま時間がたった接続を閉じた）· `create_limited`
  （WARNING。接続元のルームを作る回数の上限で断った。接続元は出さない）。載せるのは
  `service`（`Service.key`。`anime_store` / `dmm_tv`）· `room_id` · `user_id`（UUID）と
  件数だけ。`video_operation` · `reaction` · `sync_*` · `operation_notification` は
  1 ルーム N 人で増幅するので記録しない。

## 壊してはいけないもの

- **WebSocket プロトコル**: `format.py` の `action` 値・フィールド名・ネストは
  `extension/src/domain/protocol.ts` と一致させる。基底型のフィールド（`response`）は
  `SerializeAsAny` を付けないとサブクラスのフィールドが直列化で落ちる。
- **受信の検証**: クライアントの入力は `format.py` の `*Request` で検証する。長すぎる文字列は
  弾かずに切り詰める（保存する値の上限は `models.py`、配信するだけの値の上限は `format.py` の
  定数）。配信するだけの値にも上限を付ける（ルームの全接続へ渡るので）。検証エラーや想定外の
  例外では、`handle_exception` が退室の後始末をしてから接続を閉じる。例外を素通しすると
  `disconnect` が呼ばれず、在室者が Redis に残る。
  - 受け付けなかったメッセージは `event` 付きで記録する。壊れたフレーム `malformed_frame`
    （`kind` · `length`）· 検証エラー `invalid_message` · 想定外の例外 `action_failed`（ERROR）·
    未知の action や action の無いメッセージ `action_rejected`（`status_code`。エラーを返すだけで
    切らない）。どれも `service` と `action`（64 文字まで）を載せ、入力そのものは載せない。
  - JSON として読めない・オブジェクトでない・バイナリ・大きすぎるフレームは、振り分け
    （`receive_json`）より前で落ちるので、`BasePartyConsumer.receive` で同じ後始末をする。
  - 保存できない文字（組の無いサロゲート（JSON の `"\ud800"`）と NUL（`"\u0000"`））は、フレームを読んだ直後
    （`consumers._frame_content`）に、値もキーも入れ子の奥まで U+FFFD に置き換える（`format.replace_unstorable_characters`。
    弾かず、接続も切らない）。サロゲートは UTF-8 にできず、PostgreSQL · 在室情報の Redis · 本番の channel layer（msgpack）·
    ログのどこにも書けない。NUL は PostgreSQL の text · jsonb に書けない。項目ごとに直すと、後から足した項目で漏れる。
    元の文字列にそのエスケープ（か生の文字）が無いフレームはたどらない（細工した 64 KiB のフレームでも、たどる分の重さを
    ふつうのフレームに負わせない）。REST の常設ルームの名前は `clean_name` が断る（400）。
  - 入室の途中（在室情報への書き込み）で落ちても、在室者 0 人のルームや、誰も片付けない在室者を残さない。例外はどれも、
    後始末の後で `handle_exception` へ渡す（1011）。
    - `create` は作ったルームを閉じる（`room_closed` の `reason` は `create_failed`。入室順の採番は延べ人数に残さない）。
      常設ルームへの読み込みなら、閉じる前に常設ルームを前の集まりへ戻す（`fixed_rooms.restore_session`。前の集まりに
      いた人へは、まだ移動を知らせていない。しおりと履歴は読み込んだ話へ進んだまま）。後始末の段（戻す · 採番を消す ·
      閉じる）は、どれが落ちても `room_close_failed` を残して次へ進む。その間に同じ常設ルームへ別の読み込みが進んで
      いたら戻さない（前の集まりは外れたまま残る。受け入れている競合で、理由は `restore_session` の docstring）。
    - `join` は、取り消した猶予つきの削除を予約し直す。
    - 書いた後で応答だけが切れた在室者（MULTI/EXEC は実行された）は、`repository.add_user` がすぐに猶予の切れる離席にし、
      掃除が通常の退室として片付ける（どの接続にも結び付かないので、そのままでは離席にも退室にもならない）。
  - 猶予が切れて閉じ始めた空のルームの削除は、取り消さない（DB のスレッドに入った処理は止まらず、取り消すと `room_closed`
    の記録だけが抜ける）。その間に入りかけた `join` は、閉じた後の読み直し（`RoomLostError`）で `failed_join` を受け取って閉じる。
  - action の振り分けは `consumers.py` の `@action()` と `receive_json`（メッセージの `action` の値が
    メソッド名）。未知の action と action の無いメッセージには `{"errors", "data", "action",
    "response_status": 405, "request_id"}` を返す（以前の djangochannelsrestframework と同じ形）。
  - 1 メッセージの上限は uvicorn の `ws_max_size`（既定 16 MiB）を `d_party/workers.py` で
    64 KiB にしている。`gunicorn.conf.py` の `worker_class` を `uvicorn_worker.UvicornWorker` に戻さない。
- **流量の上限**: クライアントが送る action（ルームへ配る `video_operation` · `operation_notification` ·
  `reaction` · `effect` · `user_list` · `update_setting` と、本人へ答えるだけの `sync_request` · `ping`、
  ルームの行をロックする DB のトランザクションになる `delete_room`）は、
  接続ごとのトークンバケット（`streamer/throttle.py` の `ACTION_RATES`）で回数を抑える。1 人の送信が在室者の
  数だけ配られる · 答えるたびに Redis を読むため。
  超えた分は検証もせずに黙って捨て、接続は切らない
  （1008 で切ると拡張機能は再接続しないので、一瞬超えただけの正規の利用者が退室になる）。上限は拡張機能が普通に送る量
  （ハートビートは 5 秒に 1 回、`ping` は入室直後に 3 回とその後 30 秒に 1 回）より十分に大きくする。
  拡張機能の送り方を変えたらここも見直す（拡張機能のテストの偽のサーバーが同じ数字を持ち、
  100 人のシミュレーションで 1 件も捨てられないことを確かめている。数字は `test_protocol_contract.py` が比べる）。
  エフェクト（`effect`。花火など、全員の画面を数秒おおう演出）だけは意図して絞っている（続けて 2 回、
  その後は 5 秒に 1 回）。種類の一覧は拡張機能が持ち（`extension/src/domain/effects.ts`）、backend は
  文字列として配る。統計に数えるのは `models.EffectType`（一覧の写し。`test_protocol_contract.py` が
  拡張機能 · 公開サイトの統計の `Effects.tsx` と突き合わせる）にある種類だけで、知らない種類は配るが数えない
  （拡張機能が先に種類を足しても、統計に知らない値が入らない）。
- **接続 · ルームの数の上限**（`consumers.py` の頭の定数）: 接続を張り続ける · ルームを埋める · 作り続けるだけで、
  全員のルームを止めさせない。nginx の訪問者ごとの上限（`infra/AGENTS.md`）の内側で、backend も数える。
  - worker ごとの接続は `MAX_CONNECTIONS_PER_WORKER`（500）まで。超えた接続はハンドシェイクで断る（`connect` で
    `accept` しない）。uvicorn の `limit_concurrency` は WebSocket の upgrade を数えないので使えない。値は Helm の
    django の `resources`（worker 3 つ · 1Gi で約 2,000 接続）に収まるようにする。worker の数 · メモリを変えたら見直す。
  - ルームにいない接続（create / join / spectate を送らない · ルームが閉じた後も開いたまま）は `IDLE_TIMEOUT_SECONDS`
    （30 秒）で閉じる（1000）。拡張機能とタイマー画面は、つないだらすぐに送る。create / join / spectate を受けたら
    止める（入室の処理の途中で閉じない。入れずに終わる道はどれも接続を閉じる）。
  - 1 つの接続で入れるルームは 1 つだけ（`_entered`）。`room_deleted` を受けた接続はルームから外れ（`_detach`）、
    その後の action はルームへ届かない（閉じたルームの Redis の数を作り直さない · 閉じ直す DB のトランザクションを
    繰り返さない）。拡張機能は `room_deleted` で自分から閉じ、次のルームには新しい接続で入る。
    そのため `room_deleted` は、ルームを閉じ終えてから配る（`_close_room` · `_room_lost` · `closing.close_and_notify`）。
    閉じるのに失敗したまま配ると、外れた接続は切断しても退室にならず、在室者が残る。閉じた後の配信の失敗は記録するだけで
    呼び出し側を失敗にしない（`_notify_room_deleted`。`room_notify_failed`）。全員が抜けて猶予つきの削除で閉じたルームにも
    配る（残っている観覧へ。配らないと観覧は外れず、閉じたルームを見たまま接続も閉じない）。
  - 外れた接続へは、外れる前に積まれていた配信（同じルームの 2 通目の `room_deleted` など）も渡さない（`room_send` などが
    `_room` の無い接続では何もしない）。
  - 知らせを取りこぼした接続（入室と閉じるのが行き違った · 配るのに失敗した）は、閉じていることに気付いたら、自分にも
    `room_deleted` を知らせて外れる（`_room_gone`。閉じたのが自分なら、ふつうどおり全員へ配る）。気付くのは、在室者の操作 ·
    `ping` · `sync_request` · ホスト宛ての配信での `RoomLostError`（ゲストがふだん送るのは `ping` だけなので、`ping` でも
    在室情報を確かめる。`repository.read_live_playback`）と、結び付いた直後の確かめ直し（観覧 · 切断から戻る join ·
    常設ルームへの読み込み。join の新しい入室は `refresh` が確かめる）。自分への知らせは直接送らず、自分の配信の列の
    最後に積む（先に積まれていた `room_moved` などを追い越すと、外れた後に届くそれらが捨てられて消える）。閉じ直す
    （DB のトランザクション）のは最初に気付いたときだけで、知らせは気付くたびに積む（pub/sub のチャンネルレイヤは、
    受け手がつなぎ直している間の配信を落とす）。積めなくても直接は知らせない（この worker がもう受け取っている
    `room_moved` などを追い越すと、それが捨てられる）。記録して、次に気付いたときに積み直す。ただし、次に気付く機会が
    無い接続（観覧は何も送らない。入室の応答（create · join。切断から戻る join も）をまだ返していない拡張機能は `ping` を
    送らない。`_answered`）には、積めなかったときだけ直接知らせて外す（取り残さないため）。
    join で入室を書いた後にルームが無いと気付いたら、閉じたのが自分でも別の処理でも `failed_join` で答えて閉じる
    （まだ join に答えていない。全員への知らせが届くのを当てにしない）。常設ルームへの読み込みで作った集まりが、
    入り終える前に閉じられていたら（URL の再発行が重なった）、読み込んだ人へは `room_deleted` を返し、前の集まりは
    移さずに閉じる。気付くのは、入った直後 · 再生状態を始める所 · 前の集まりを移す直前の 3 か所（常設ルームの行の
    ロックは持たないので、その後で閉じられると、前の集まりの人は閉じた集まりへ移ろうとして `failed_join` になる）。
  - 1 つのルームの人数は `MAX_ROOM_MEMBERS`（200。離席中の人も数える）まで。入室のたびに全員へ一覧を配るので、
    上限が無いと人数の 3 乗で増える配信で worker を止められる。満員の `join` には `failed_join` を返して閉じる
    （プロトコルは変えない。拡張機能は「ルームに参加できませんでした」を出す）。戻る `join`（`resume_token`）は数えずに通す。
  - 接続元（`CF-Connecting-IP`。IPv6 は /56。`d_party/client_ip.py` の `client_key_from_headers`）ごとに、ルームを作れるのは
    `ROOM_CREATION_WINDOW_SECONDS`（1 時間）に `ROOM_CREATION_LIMIT`（30）回まで（常設ルームへの読み込みも 1 回）。
    数は Redis（`presence.take_creation`。断った分も数える）。超えたら `failed_create` を返して 1008 で閉じる（拡張機能は
    入り直さず、「ルームを作った回数が多すぎます」を出す。知らない版は「接続に失敗」になる）。ヘッダーが無い接続
    （クラスタ内 · dev）は数えない。閉じたルームの行は統計のために残るので、上限が無いと DB が際限なく増える。
- **統計の数え方**: 利用者数（日別 · 期間内 · 時間帯別の平均 · 曜日別の平均）は、
  参加ユーザーの行数ではなく入室数の集計（`HourlyEntryStat`。`entries.py`）から数える。
  入室（create と join）のたびに `repository` が 1 を足し、失敗しても入室は止めない（本番の migrate は
  新しい Pod が動き出した後に走る）。「接続中」の人数だけは、alive なルームの在室者を Redis から数える。
  管理画面のルーム一覧の延べ人数（`total joined`。作成と参加の数で、再接続で戻った分は数えない）は、続いている
  ルームは `meta` の `seq`（入室順の採番）から読み、閉じるとき（`repository.close_room_now`）に `RoomEntryStat`
  （ルームと 1 対 1）へ移す。`Room` の列にはしない（migrate の前の新しい Pod でルームを引けなくなる）。
  移せなかったとき（テーブルがまだ無い）は、エフェクトと同じく捨てて `entry_fold_failed`（ERROR）を記録し、
  ルームは閉じる。在室情報が消えていたルームは数が分からないので行を作らない（一覧は空欄）。
  リアクション数 · エフェクト数は `DailyReactionStat` · `DailyEffectStat` に入った分だけで、続いているルームの分は
  ルームが終わってから入る。
- **リアクション · エフェクトの数え方**: 押されるたびに行を作らず、ルームごとの Redis のハッシュ
  （`dparty:room:<room_id>:reactions` · `:effects`。`<日付>:<種別>` → 件数）へ足す。ルームを閉じるとき
  （`repository.close_room_now`）に、ルームの行をロックしてから読んで `DailyReactionStat` · `DailyEffectStat` へ足し、
  同じトランザクションで論理削除する（終了が重なっても 2 回足さない。途中で落ちたら Redis に残る）。
  リアクション禁止のルームでは、どちらも配らず数えない。統計 API は `statistics/reaction-count` ·
  `reaction-all-count` · `effect-count`（種類ごと。エフェクトの合計の API は作っていない）。
  エフェクトの数を足せなかったとき（`DailyEffectStat` がまだ無い。本番の migrate は新しい Pod が動き出した後に
  走る）は、その分を捨てて `effect_fold_failed`（ERROR）を記録し、ルームは閉じる。`DailyEffectStat.effect_type` は
  choices にしていないので、種類を足しても migration は要らない。
  Redis が再起動すると、続いていたルームの分は統計に入らない。以前の 1 件ずつのテーブル
  （`streamer_animereaction` / `streamer_dmmreaction`）は migration 0010 で集計へ足してから消した。
- **在室情報（`presence.py`）**: 参加者（表示名 · アイコン）· ホストは Redis にだけ持ち、
  PostgreSQL には書かない（残るのはルームの行 · ルーム設定 · 統計の集計）。以前の参加ユーザーの
  テーブル（`streamer_animeuser` / `streamer_dmmuser`）は migration 0009 で消した。
  - キーはルームごとに `dparty:room:<room_id>:meta` / `:members`（再接続トークンと今の接続も持つ）/ `:order` /
    `:reactions` · `:effects`（ルームが終わるまで数えている分）/ `:playback`（再生状態。下の「再生の同期」）。入室順は時計ではなく
    ルームごとの連番で決める（ホスト委譲は最も早く入った在室者へ）。どのキーにも 72 時間の期限を付ける
    （ルームの寿命 24 時間より長く）。
  - 閉じたルームのキーは作り直さない。リアクション · エフェクトの数は `meta` の `alive` があるときだけ足す
    （`presence._count`。WATCH / MULTI）。閉じたルームのキーは誰も消さないので、作り直させると 72 時間残り、
    閉じたルームへ送り続けるだけで Redis を埋められる（`maxmemory` が無いので OOM で落ち、全員のルームが終わる）。
  - ルームの外のキーは、離席者の `dparty:away`（下の「離席と再接続」）と、接続元ごとのルームを作った回数の
    `dparty:create:<接続元>`（上の「接続 · ルームの数の上限」。期限は窓の長さ）。
  - **Redis から消えたらルームは終わり。** Redis は永続化していないので、再起動で在室情報は消える。
    目印（`meta` の `alive`）が無いルームは、気付いた接続（`RoomLostError`）· 入室しようとした接続 ·
    `close_expired_rooms` のどれかが通常どおり閉じ（論理削除）、`room_deleted` を
    配信する。`room_closed` の `reason` は `presence_lost`（WARNING）。作り直しはしない。
  - Redis は `maxmemory` を設定しない（noeviction）。eviction を有効にすると在室中のルームが消える。
  - Lua スクリプトは使わない（テストの fakeredis で動かすため。原子的に要る箇所は WATCH / MULTI）。
  - 同期クライアントなので、consumer からは `repository.py` 越しに呼ぶ。Redis にしか触らない関数は
    `_redis_only`（スレッドプール）で包み、DB 用の 1 本のスレッド（`database_sync_to_async`）に並べない。
- **ルームのテーブル**: 全サービス共通の `Room`（`service` · `code` · `meta`（JSON）· ルーム設定の 3 列）·
  `DailyReactionStat` · `DailyEffectStat` · `HourlyEntryStat` · `RoomEntryStat`（閉じたルームの延べ人数）。
  サービスは `service` 列（`Service.key`）で分ける。
  - 作品の指定は `meta` に持つ（dアニメストアは `{"part_id": ..}`、DMM TV は `{"season": .., "content": ..}`）。
    WebSocket に載る `part_id`（文字列）との変換は `Service.to_meta` / `to_part_id` だけが行う。サービスを
    足すときは `ServiceKey` と `Service` を足し、列は増やさない。
  - 続いているルームだけの部分索引（`room_alive_created`。`created_at` · `deleted_at IS NULL`）を持つ。閉じたルームの行は
    消さずに残し続ける（下の「ルームの寿命」）ので、続いているルームを数える · 探す問い合わせが閉じた行を全部
    読まないようにする。migration 0017 は `AddIndexConcurrently`（作る間もルームの行の書き込みを止めない）。
  - 主キーは UUID（`room_id`）のまま。WebSocket · 在室情報 · ログはこれで引く。`code` は共有 URL
    （`/room?code=`）を短くするための値で、`secrets` で作る base62 の 11 文字（約 65 bit）。UNIQUE 制約で
    重複を弾き、当たったら引き直す（`repository._insert_room`）。短くしない（推測で当たるようになる）。
    拡張機能へは `create` / `join` の応答の `room_code` で渡す（共有 URL を組み立てるため）。
  - URL を知っていることが入室の条件。コードも `room_id` も、どちらかを知っていれば入室できる
    （`GET /api/v1/rooms/{room_id}` はコードも返す）。アプリのログには `room_id` だけを出し、コードは
    出さない。nginx のアクセスログには、これまでの id のロビーと同じく、開かれた URL が残る。
  - 移行の経緯: サービスごとのテーブル（`streamer_animeroom` ほか）からは、migration 0011 が行を写して
    トリガーで同期し、0012 がモデルだけを消し（DB はそのまま。前のリリースへ戻せた）、0013 が元のテーブル ·
    トリガー · 関数を DB から消した。0013 を当てた後は、0012 より前のリリースへ戻せない。0013 の逆向きは
    空のテーブルを作り直すだけ（開発 · テストで前の migration へ戻るためのもの。行は戻らない）。
- **常設ルーム（`fixed_rooms.py`）**: ずっと同じ共有 URL（`/room?code=<12 文字>`）で集まれ、作品を差し替えられる
  ルーム。1 回ごとの集まりは今までどおりの `Room` で、常設ルームの側の `FixedRoom.session`（`Room` への
  OneToOne）で結び付ける。入退室 · 同期 · 統計 · 寿命（24 時間）は `Room` のまま変えない。
  - **`Room` に列を足さない。** `RoomEntryStat` と同じ理由（本番の migrate は新しい Pod が動き出した後に走るので、
    `Room` に列を足すと migrate までの間ルームを引けなくなる）。ふつうのルームの処理から常設ルームの表に触る所
    （閉じるときのしおり · 話が移ったときの履歴 · 入室の応答の `fixed_room` · cron）は、表がまだ無くても止めない
    （`repository._guarded` · `fixed_room_of` · `close_expired_rooms._fixed_room_sessions`）。
  - コードは base62 の 12 文字（ルームは 11 文字）。共有 URL の形は同じで、長さでどちらの表を引くかが決まる。
    `GET /api/v1/rooms?code=` に常設ルームのコードを渡すと、続いている集まりのルーム（`code` は常設ルームの
    コード）を返す。拡張機能の `content-version` がロビーでサービスを調べるのに使う。
  - **読み込み**: WebSocket の `create` に `fixed_code`（とオーナーだけが読み込める常設ルームでは `owner_key`）を
    付ける。常設ルームの行をロックして新しい `Room` を作り、結び付け直し、しおり · 履歴をその話にする。続いていた
    前の集まりがあれば、そこにいた全員へ `room_moved`（サービス · `part_id` · 新しい `room_id` · 題名 · 読み込んだ人）を
    送ってから、ふつうに閉じる（`room_deleted` も届く。`room_moved` を知らない版の拡張機能のため）。URL は載せない
    （受け手が組む）。読み込めなければ `failed_load` を返して接続を閉じる。`create` / `join` の応答には
    `fixed_room`（コード · 名前 · アイコン）を載せ、`room_code` は常設ルームのコードにする（共有 URL が固定の URL になる）。
  - **しおり**（`bookmark_*`）: 読み込んだとき · 話が移ったとき（`follow_part`）· 集まりが閉じるとき
    （`close_room_now`。Redis の再生状態の位置から 10 秒戻す。状態が無ければ話はそのまま）に書く。閉じるときに
    `session` を外す。前の集まりを差し替えで閉じるときは、もう結び付いていないので書かない。
  - **履歴**（`FixedRoomHistory`。画面での呼び名は「視聴履歴」）: 話が常設ルームの話になるたびに 1 行。直前と同じ話なら
    時刻だけを新しくする。常設ルームごとに新しい方から `HISTORY_LIMIT`（1000）行。誰が見たかは持たない。行数は
    プライバシーポリシー（正本の `extension/PRIVACY.md` と公開サイトの写し）に書いてある（`test_protocol_contract.py` が
    突き合わせる）。
    - 読むのは新しい順に `HISTORY_PAGE_SIZE`（100）行ずつ（`fixed_rooms.history_page`）。常設ルームの応答には最初の
      ページと `history_next_cursor` だけを載せ（ロビーは待つ間これを 3 秒ごとに読み直す）、続きは
      `GET /api/v1/fixed-rooms/{code}/history?cursor=`。カーソルは最後の行の並びの列（時刻 · id）の base64url で、
      読む間に行が足されても続きのページはずれない。形が違えば 400。
    - 各行の `url` はその話の再生ページ（`party=join` を付けない。ロビーが別タブで開く）。
    - 管理画面では常設ルームの編集画面に並べず（inline にすると 1000 行のフォームの項目で保存の上限
      `DATA_UPLOAD_MAX_NUMBER_FIELDS` を超える）、編集画面から常設ルームで絞った履歴の一覧（ページ送り · 消せる）へリンクする。
  - **続きから**（`POST /api/v1/fixed-rooms/{code}/session`）: しおりから `Room` を作り、在室情報を開き、再生状態を
    停止で始めておく（`presence.start_playback`）。最初に入った人がホストになる（`ensure_host`）。作ったら 201、続いている
    集まりがあればそれを 200 で返す（常設ルームの行のロックで、同時に押されても 1 つ）。誰も入らなかった集まりは
    `close_expired_rooms` が閉じる（`reason` は `unused`。作成から 5 分 · 入室順の採番が 0 · 常設ルームの集まり）。
  - **オーナー**: 拡張機能が作る匿名の鍵（32 バイトの乱数の base64url。`chrome.storage.sync`）。REST は
    `X-Owner-Key` ヘッダーで受け、DB には SHA-256（`owner_key_hash`）だけを持つ。鍵も常設ルームのコードもログに
    出さない（ログは `fixed_room_id`）。1 つの鍵で `MAX_FIXED_ROOMS_PER_OWNER`（5）まで（鍵ごとの
    `pg_advisory_xact_lock` で、同時に作っても超えない）。作る · 変える · URL の再発行 · 履歴の消去 · 削除は
    オーナーだけ。読む · 続きからは、コードを知っていれば誰でもできる。
  - **URL の再発行**（`closing.rotate_fixed_room`）は、続いていた集まりも閉じて `room_deleted` を配る（`reason` は
    `fixed_room_rotated`）。集まりを続けると、その `room_id` を控えていた人（締め出したい、前の URL を知っている人）が
    `room_id` で入り直し、入室の応答で新しいコードを受け取れてしまう。しおりには閉じた時点の話と位置が残り、新しい URL の
    「続きから」で再開できる。2 段で行う。まず常設ルームの行をロックした 1 つのトランザクションで、コードを変え、集まりとの
    結び付きを外してしおりを書く（`session_closed`。その間に前の URL で「続きから」· 読み込みをさせず、外した後の集まりからは
    新しいコードを引けない）。次に集まりをふつうに閉じて知らせる（`close_and_notify`）。ルームの行は 1 段目でロックしない
    （ルームを閉じる処理は ルーム → 常設ルーム の順にロックするので、逆の順で待ち合わない）。ロックの問い合わせには
    集まりを結合しない（`select_related`）。読み込み · 「続きから」がロックを持っている間に待つと、PostgreSQL はロックした
    行だけを読み直し、結合した集まりは待つ前のまま返すので、新しく結び付いた集まりを見落とす。2 段目が失敗しても
    URL はもう変わっているので、`room_close_failed` を記録して新しいコードを返す（外れた集まりは空になるか寿命で閉じる）。
  - 削除は論理削除にしない（履歴ごと消す。プライバシーポリシーの約束）。続いていた集まりは閉じて `room_deleted` を配る。
    集まりは常設ルームの行をロックした後に読む（URL の再発行と同じく、読み込み · 「続きから」が結び付けた集まりを見落とさない）。
    集まりを閉じるのは、常設ルームを消したことがコミットされた後（`transaction.on_commit`。管理画面の 1 件の削除は Django が
    トランザクションで包むので、その中で閉じると 常設ルーム → ルーム の順にロックすることになる。REST と一覧でまとめて
    消すときは包まれていないので、1 件ずつコミットしてすぐ後に閉じる）。閉じるのに失敗しても削除は失敗にしない
    （`room_close_failed` を記録する。`reason` で再発行か削除かが分かる。URL の再発行の 2 段目と同じ `closing._close_session`）。
    オーナーの削除（REST API）も管理画面の削除（1 件 · 一覧でまとめて）も `closing.delete_fixed_room` を通す。
  - 今の状態（`live` · `idle` · `empty`）は列に持たず、集まり · 在室情報 · しおりから `fixed_rooms.status` が決める。view は
    状態の判定 · 履歴のクエリ · 在室情報の読みを持たない（応答の形へ並べるだけ）。
  - REST の書き込みは IP ごとに回数を抑える（`fixed_room_views.py` の `FixedRoomWriteThrottle` · `FixedRoomSessionThrottle`。
    IP は `client_ip`）。名前は 1〜30 文字で、制御文字 · 書式文字 · 組の無いサロゲートは使えない（`clean_name`。拡張機能の
    `cleanFixedRoomName` と同じ規則）。名前は OGP に出る。
  - アイコン（`FixedRoom.icon`）は react-icons のキー。選べる一覧は `packages/ui/src/roomIcons.tsx` が持ち、backend は
    形（英数字 64 文字まで。`clean_icon`）だけを確かめる（ユーザーのアイコンと同じ。一覧に無いキーは表示する側が既定の
    絵にする）。既定の `DEFAULT_FIXED_ROOM_ICON`（`FaCouch`）は一覧の既定と揃える（`test_protocol_contract.py`）。
    `create` / `join` の応答の `fixed_room` にも載せる（共有パネルに出す）。
  - 画面での呼び名は「常設ルーム」。コード · API · 表の名前は fixed room のまま（`FixedRoom` · `/fixed-rooms`）。
    管理画面のサイドバーの「同時視聴」に一覧がある（既定の並びは最後に使った（読み込み · 続きから）のが新しい順で、
    まだ使っていないものは後ろに作ったのが新しい順）。コードは管理画面でも読むだけ（共有 URL として配られている。
    変えるのはオーナーの「URL を再発行」だけ）。
- **論理削除**: `objects.alive()` / `delete()`（論理）/ `delete(hard=True)`（物理）の意味を変えない。
  管理画面の独自アクション（`logically_delete` / `revive`）は管理画面の履歴（LogEntry）に残らないので、
  `admin_logically_deleted` / `admin_revived`（`model` · `count` · `pks`（100 件まで）· `admin_user_id`）で記録する。
- **REST API**: `api/urls.py` のパスとレスポンスの形は外部から参照される。
  レスポンスの形は `api/serializers.py` に宣言し、`@extend_schema` の `operation_id` が
  TypeScript の関数名になる。変えたら `openapi.json` を再生成する（手順はルートの `AGENTS.md`）。
  バージョン確認は `CHROME_EXTENSION_REQUIRED_VERSION` が `x.y.z` でないと全員に 406 を返すので、
  そのときは `required_version_misconfigured`（ERROR）を記録する。拡張機能から届くバージョンも設定の値も、
  アナウンスと同じ `announcements/versions.py` の `parse`（Chrome の manifest と同じ形。各部は 0〜65535 の ASCII の数字）で
  読み、読めなければ 406 を返す（`\d+` と `int()` で読むと、4300 桁を超える数字が 500 になり、ASCII でない数字も通る）。拡張機能はロビー（`content-version`）と
  サイドバーで呼び、`is_possible: false` ならロビーは更新を促し、サイドバーは「ルームを作成」を無効にする
  （406 では止めない）。値を上げると、それより古い版はその場でルームを作れなくなる。
  - ルームは 1 つのリソース。`GET /api/v1/rooms?code=<code>`（共有 URL のコードで引く。`code` が無ければ
    400、形が違えば DB を引かずに 404）と `GET /api/v1/rooms/{room_id}`（id で引く。id で開くロビー用）が
    同じ形（`room_id` · `code` · `service`（`Service.slug`）· `title` · `meta` · `redirect_url`）を返す。
    生きているルームだけを返し、無ければ 404。サービスはパスに入れない（応答の `service` で分かる）。
  - 統計は `GET /api/v1/statistics/<名前>`。全サービスの合算。
  - 常設ルームは `/api/v1/fixed-rooms`（上の「常設ルーム」）。REST の書き込みの口はここだけで、認証は DRF ではなく
    `X-Owner-Key` を view で見る（`DEFAULT_AUTHENTICATION_CLASSES` は空のまま）。
  - **パスはリソース（名詞）だけにし、操作は HTTP のメソッドで表す。** 動詞のパス（`/rotate` など）· 一覧の絞り込みを
    パスにしたもの（`/owned` など）· 操作のフラグを PATCH の本文に入れること（`clear_bookmark: true` など）はしない。
    常設ルームの一覧は `GET /fixed-rooms`（`code` を渡せばそのコードのもの、渡さなければ `X-Owner-Key` の鍵のもの）、
    下のリソースは `POST .../codes`（新しいコードの発行。前のコードは使えなくなる）· `DELETE .../bookmark` ·
    `GET` / `DELETE .../history` · `POST .../session`。作ったら 201 と `Location`、消したら 204、リソースに無いメソッドは 405。
    PATCH は属性（名前 · アイコン · 読み込める人）だけを変える。一覧は `api/fixed_room_views.py` の頭。
- **WebSocket の Origin**: `asgi.py` の `OriginValidator` は、拡張機能が注入される
  `D_ANIME_STORE_DOMAIN` · `DMM_TV_DOMAIN` と、タイマー画面の `MY_DOMAIN`（`www.` 付きも）だけを許可する
  （`DEBUG=1` は `*`）。content script の WebSocket の Origin は注入先のページになるので、
  対応サービスを増やしたらそのドメインも足す。旧ドメインの `anime.dmkt-sp.jp` は名前が引けない（以前は
  `animestore.docomo.ne.jp` へ 301 で転送されていた）ので許可していない。
  拒否は 403 で閉じるだけなので、弾いた Origin を `origin_rejected`（WARNING · `origin`。200 文字まで）
  で記録する（`LoggingOriginValidator`）。配信サービスがドメインを変えたときはここに出る。
- **ヘルスチェック（`/api/v1/health`）**: PostgreSQL と Redis まで確かめ、どれかが落ちていれば 503
  （本文は空）。拡張機能は 200 以外で「ルームを作成」ボタンを無効にする。コンテナの
  liveness / readiness には使わない（DB の障害で django が再起動を繰り返すため。probe は TCP）。
  pytest は Redis なしで走るので、200 を期待するテストでは `_redis_ok` を差し替える。
- **アナウンス**: `GET /api/v1/announcements` は配信中（`starts_at` ≤ 現在 < `ends_at`）だけを
  開始が新しい順（種別は見ない。同じ開始なら id の大きい順）で返す。認証不要・読み取り専用で、作成・編集・削除は管理画面だけ（REST の書き込み口は
  作らない。作るなら認証と `IsAdminUser` を付ける。既定の `DEFAULT_AUTHENTICATION_CLASSES` は空）。
  `Cache-Control: public, max-age=60` なので、管理画面での変更は最大 60 秒遅れて届く。
  開始 < 期限は DB の制約でも守る。
  - 本文には Markdown のインラインリンク `[テキスト](URL)` だけを書ける（`announcements/links.py`）。
    URL は `https://` で始まり、ホストがあり、空白・制御文字・バックスラッシュ・ユーザー情報を含まないものだけ。
    許可しない URL・空のテキスト・崩れた書き方（`](` の名残り）は管理画面のフォームエラーにする。
    拡張機能の `domain/announcementText.ts` が同じ規則で読むので、片側だけ変えない。
  - 本文の上限は 2 つ。表示される文字数（リンクはテキストだけを数え、URL は数えない）が
    `MESSAGE_DISPLAY_MAX_LENGTH`（60。拡張機能の幅に合わせている）、URL を含む生の文字列が
    `MESSAGE_RAW_MAX_LENGTH`（500。DB の列の長さ）。
  - API は本文を生の文字列のまま返す（形は変えない）。リンクに対応していない古い拡張機能では
    `[テキスト](URL)` がそのまま出るので、リンクを使う行は対象バージョンの下限を対応した版以上にする。
  - 配信対象の拡張機能のバージョンは、下限・上限（どちらも任意・両端を含む）で絞れる。
    `?extension_version=x.y.z` を付けると対象のものだけを返し、省略すると絞り込まない。形式が
    不正なら 400（`{"message": ...}`）。拡張機能は manifest の `version` を付けて呼ぶ。
  - バージョンは `announcements/versions.py` の `ExtensionVersionField` で、各部を 10 進 5 桁に
    詰めた整数（`2.15.0` → `2_00015_00000`）として `bigint` の 1 列に持つ。DB の比較が数値の
    順（`2.10.0` > `2.9.0`）になる。Python 側では `x.y.z` の文字列で扱い、比較の lookup に
    文字列を渡せる。受け付けるのは数字 3 つで、各部は 0〜65535（Chrome の manifest と同じ）。
    下限 ≤ 上限は `clean()` と DB の制約の両方で守る。
- **離席と再接続**: 接続が切れても、すぐには退室にしない。Pod の入れ替え（uvicorn が 1012 で閉じる）や
  回線の瞬断で、拡張機能が同じ参加者として戻れるようにするため。
  - 閉じ方が `DEPARTING_CLOSE_CODES`（1000 · 1001 · 1005。タブを閉じた・退室した）なら即退室。それ以外
    （1012 · 1006 など）は**離席**にして `AWAY_GRACE_SECONDS`（60 秒）待つ。離席の間は在室者のまま
    （人数 · 一覧 · ホストは変わらず、`leave` も配らない）。
    こちらの不具合で閉じるとき（`handle_exception` の 1011）も離席にする。検証エラー（1008）は即退室。
  - 離席は全ルーム共通の zset `dparty:away`（member `<room_id>:<user_id>`、score は期限）に持つ。
    各ワーカーの asyncio タスク（`_sweep_forever`。`AWAY_SWEEP_SECONDS` ごと）が
    期限切れを退室にし、通常の退室と同じ後始末（`leave` の配信 · ホスト委譲 ·
    `owner_leave_delete` · 空ならルームを閉じる）をする。どのワーカーが拾ってもよく、
    `presence.expire_away` が WATCH / MULTI で 1 回だけ成立させる。
  - 掃除のタスクはワーカーの起動時に始める（`d_party/asgi.py` の `lifespan`。uvicorn が呼ぶ）。入れ替え後に
    接続が 1 つも来なくても、前の Pod が残した離席者を片付けるため。dev の `devserver.py` も
    lifespan を呼ぶ。lifespan を呼ばないサーバーでも止まらないよう、接続のたび（`connect`）にも
    `ensure_sweeper()` を呼ぶ。`ProtocolTypeRouter` から
    `lifespan` を外さない。
  - 掃除は 1 人ずつ try で包み、失敗しうる DB の読み（ルーム · 設定）を退室させる前に済ませる
    （退室だけして後始末が抜けると、ホスト不在や空のルームが残る）。失敗は `away_sweep_failed` で
    記録し、次の回にやり直す。
  - 本人への `create` / `join` の応答にだけ `resume_token`（`<user_id>.<乱数>`）を載せる。他の参加者へ
    配るメッセージ · `user_list` · ログには載せない。`join` に `resume_token` を付けて戻ると
    （`_resume`）、同じ `user_id` · ホスト権限 · 入室順のまま復帰し、`user_add` は配らず入室数も足さない。
    トークンが合わない · 猶予が切れた後は、新しい参加者としての通常の入室になる（弾かない）。
  - 在室者ごとに今の接続（channel 名。`members` の `conn`）を持つ。古い接続の `disconnect` が遅れて
    届いても、`conn` が違えば退室 · 離席にしない。まだ生きている古い接続があるまま同じトークンで
    戻ったら、古い方へ `superseded` を送って 4001 で閉じさせる。
  - ホストが離席している間に入った人はホストにならない（委譲は猶予が切れたとき。離席していない人を
    優先する）。入室のたびに `ensure_host` を呼び、ホストが在室していなければ委譲と同じ規則
    （最も早く入った、離席していない人）で決めて `host_change` を配る。全員が抜けたルームへ猶予の間に
    入った人はホストになる（本人へは `join` の応答の `is_host` で伝え、`host_change` は送らない）。
    ホストが抜けて委譲される前に入った人がいても、委譲と同じ人が選ばれるので 2 人がホストにはならない。
    入室した接続は、在室者になったらすぐルームへ結び付け（`_enter`）、ホストかどうかは `ensure_host` の後に
    Redis から読み直す（同時に入った接続や委譲に、自分が選ばれていることがある）。
  - テストでは掃除のタスクを起動しない（`conftest.py` の `stop_away_sweeper`）。掃除は `sweep_away()` を
    直接呼んで確かめる。
- **観覧専用（`spectate`）**: 在室者にならずにグループへ読み取り参加する（人数・一覧・
  ホスト委譲・自動削除に影響しない）。フロントのタイマー画面が使う。`host_send` は
  接続の参加者が `None`（観覧）の場合を必ずガードする。フロントのオリジンから張るので `asgi.py` で `MY_DOMAIN` を許可している。
  - 観覧へ渡すのは再生の操作（`video_operation`。操作した人の `user` は除く）と `server_message`（`room_deleted`）だけ
    （`consumers._spectator_view`）。観覧は一覧に出ないので、入退室 · 一覧 · リアクション · エフェクト · 操作の通知 ·
    設定を渡すと、在室者から見えないまま誰がいて何をしているかをうかがえる。タイマー画面が読むものを増やすときは、
    ここで渡すものも見直す。
- **ルーム設定（`Room` の 3 列）**: create 時にすべて `False` で作る。変更はオーナー限定の
  `update_setting` で、`room_setting` をサーバから push する（クライアントからの read は無い）。
  - `one_way`：非オーナーの `video_operation`（`op_result` は `rejected` / `one_way`）と `operation_notification` を捨てる
  - `owner_leave_delete`：オーナー退室でルームを消す
  - `disable_reaction`：リアクションは配信も保存もしない。エフェクト（`effect`）も配信しない
- **再生の同期（`playback.py`）**: 基準はサーバーが持つ**再生状態（タイムライン）**で、誰かのプレイヤーではない。
  `Playback(rev, part_id, time, paused, rate, at, title)` を Redis の `:playback` に持ち、今の位置は
  `time + (今 − at) × rate`（停止中は `time`）。`at` と「今」は Redis の `TIME`（Pod の時計に依らない。
  Pod が入れ替わっても続く）。読むときは知らないキーを捨てる（`Playback.loads`。デプロイの途中は新旧の
  Pod が並び、前の版が書いた `changed` などが残る）。
  - `video_operation` は配る前に `playback.decide` に掛ける。結果は 4 つ。
    `APPLIED`（状態が変わった。`rev` を 1 つ進めて保存し、送信元以外へ配る）·
    `RELAY`（状態は変えずに配る。ホストの定期報告 `sync` · dアニメストアの `next` / `prev`。`next` / `prev` は
    ルームと違う話からのものも、状態の無いルームでも配り、配信の `option` も送り主の値のまま。当てるかどうかは、
    受け手が自分のいる話で決める）·
    `NOOP`（今の状態と同じ。**配らない**）· `REJECTED`（受け付けない。配らない。理由は `one_way` ·
    `part_mismatch` · `not_host` · `stale` · `unknown_operation` · `no_state`）。
  - **操作がループしない保証はここにある。** 届いた状態を当てた結果のイベント（反響）を送り返す
    クライアントがいても、今の状態と同じなので `NOOP` になり、誰にも配られない。`rev` は状態が
    変わったときにしか進まず、クライアントは自分より大きい `rev` しか当てない。`NOOP` を配るように
    変えない（1 人の反響が在室者の数だけ増幅する）。
  - 保存は WATCH / MULTI の compare-and-swap（`presence.update_playback`）。同時に届いた操作は 1 つずつ
    順に当たり、後から当たった方は前の結果を見て決まる。
  - 拡張機能は `base_rev`（当て終えていた `rev`）· `op_id` · `at`（位置を採った時刻の見積もり。
    サーバー時刻 ms。`[今 − 10 秒, 今 + 0.5 秒]` に収める）を付ける。`op_id` があれば送り主へ `op_result`
    （`applied` / `noop` / `rejected` と今の状態）を直接返す。配信にも `state` を載せる。
  - `base_rev` が無い（読めない）操作は 0（どの状態よりも古い）として当てる。定期報告は `stale`、
    `from_part_id` の無い `loaded` と別の話からの操作は `part_mismatch`、知らない操作は `unknown_operation`
    で断り、配らない。前の版の拡張機能（`base_rev` を送らない）は `CHROME_EXTENSION_REQUIRED_VERSION` で
    締め出す前提で、そのための分岐は持たない。
  - **時刻の扱い**: 状態の `at` には操作した人が位置を採った時刻を使う（サーバーの処理が遅れても、
    位置と時刻の組は操作した人のプレイヤーと合う）。例外は 2 つ。
    - 今の状態より前に採られた操作（届くのが遅れて、別の操作と行き違った）は、今の状態の `at` まで
      進めてから当てる（`_catch_up`）。`at` を巻き戻すと、その間に再生していなかった分だけ全員が先へ飛ぶ。
    - 止まっていたルームを再生へ戻す操作は、届いた時刻から進める。採った時刻から進めると、送り主の
      回線やサーバーの遅れの分だけ、ほかの全員がまだ見ていない所を飛ばす（届いた時刻からなら、遅れた
      本人が少し戻るだけで済む）。
  - **動画の終わり**: サーバーは動画の長さを知らない。最後まで再生し終えた人が `ended` を送り、
    タイムラインも終わりの手前 `END_TOLERANCE`（1 秒）まで来ていれば、そこで停止にする（最初の 1 人の分で
    止まり、続く分は `NOOP`）。止めないと、タイムラインは再生中のまま終わりを越えて進み、後から入った人が
    1 人だけ再生を始める · タイマー画面が数え続ける。先に行きすぎた人の `ended` では止めない。
  - **話の切り替え**は、ルームの話から移った人の `loaded` だけが成立させる（`from_part_id` がルームの
    話と同じときだけ。compare-and-swap）。同時に別々の話へ移った · 遅れて前の話から自動で進んだ、
    という操作ではルームは動かない（`part_mismatch`）。成立したら `Room.meta` も書き換える
    （`repository.follow_part`。行をロックしてから今の状態の話を読んで書くので、別々の接続の書き込みが
    前後しても、残るのは最新の話）。このサービスの話の id として長すぎる `part_id`（受信ではどのサービスでも
    収まる長さに切るだけ）の操作は、`decide` の前に `part_mismatch` で断る（`repository.apply_operation`。
    `Room.meta` に保存できず、タイムラインだけが移ってしまう）。
  - `create` / `join` の応答に `state` と `server_time` を載せる。ルームは状態を持たずに作られ、ホストの最初の
    操作がタイムラインを始める（`playback._begin`。ルームの行の話もそれに合わせる。状態の無いルームへの
    ゲストの操作は `no_state` で断る）。最初の操作はふつう `create` の `option`（作った人のプレイヤーの状態）で、
    起点は `create` が届いた時刻（ルームを作る DB の処理の後の時刻にすると、その分だけ作った人より遅れる）。
    `option` の無い `create`（更新していない拡張機能。サイドバーが版を確かめて「ルームを作成」を止めるのは
    v3.7.2 からで、それより前の版はロビーでしか確かめないので、プレイヤーのページからは作れてしまう）のルームは、
    ホストの次の操作か定期報告から始まる。その拡張機能は `base_rev` も
    `from_part_id` も送らないので、始まった後の定期報告は `stale`、話の切り替えは `part_mismatch` で断られ、
    同期するのは最初に話を移すまで。それ以上は対応しない（締め出す前提）。常設ルームの「続きから」の集まりだけは、
    しおりの位置で停止した状態を持って作られる（`presence.start_playback`。最初に入った人は、その状態に合わせる）。
    定期報告は、ルームと同じ話のものだけを
    配る（話の切り替えの途中の報告で、題名を別の話のものにしない）。`spectate` の応答には `option`（今の位置）を載せる。
  - `sync_request` は、サーバーが持つ状態から本人へ直接答える（ホストには聞かない。ホストの接続が
    遅くても · いなくても答えられる）。状態の無いルームでは何も返さない。クライアントからの `sync_response`
    （前の版のホストが答えていたもの）は受け付けない（未知の action として 405 を返し、配らない）。
  - `ping` には `pong`（`client_time` をそのまま返す · `server_time` · 今の `rev`）を返す。拡張機能が
    サーバー時刻との差を見積もり、配信の取りこぼし（`rev` が進んでいる）に気付くのに使う。
  - 規則を変えたら `testdata/playback_cases.json` に例を足す。backend（`test_playback.py`）と拡張機能
    （`tests/sync/fakeServer.test.mjs`）の両方が同じ例を読むので、拡張機能の偽のサーバー
    （`extension/tests/sync/fakeServer.mjs` の `decide`）も一緒に直す。
- **ghost の回収**: graceful でない停止で alive のまま残ったルームは、起動時の
  `close_active_sessions` が全サービス（`SERVICES`）について `updated_at` が 1 日以上前のものだけ閉じる（別 Pod の稼働中セッションを巻き込まない）。
  退室できなかった在室者は Redis に残り、ルームが閉じるとき（遅くとも 24 時間）に消える。
  閉じたルームは 1 件ずつ `room_closed`（`reason` は `stale`）、最後に件数を `stale_sessions_closed`
  で記録する。結果は stdout のテキストではなくログで出す（本番のログを全行 JSON に保つため）。
- **ルームの寿命**: 作成（`created_at`）から 24 時間を超えたルームは、在室中でも
  `close_expired_rooms` が全サービス（`SERVICES`）について強制クローズする（統計に alive のまま残さない）。ホストの `delete_room` と同じく
  リアクション · エフェクトを統計へ足し、ルームを論理削除して在室情報を消し、`room_deleted` を配信する。
  在室情報が消えたルーム（作成から 5 分以内は除く）も同じ run で閉じる（`reason` は `presence_lost`）。起動時ではなく
  cron で走らせる（k3s では Helm の CronJob）。閉じたルームは 1 件ずつ `room_closed`（`reason` は
  `expired`）、最後に件数を `expired_rooms_closed` で記録し、配信の失敗は `room_notify_failed`（ERROR）。
  閉じたルームの行は消さない（論理削除のまま残し続ける。古くなっても物理削除しない。延べ人数の
  `RoomEntryStat` も残る）。続いているルームを探す問い合わせは、部分索引 `room_alive_created` で閉じた行を読まない。
- **管理画面のパスキー**: django-otp-webauthn。パスワードのログインも残している。
  - URL は `/admin/passkey/`。nginx が Django へ流すのは `/admin/` 配下だけなので外へ出さない。
    `urls.py` では `admin.site.urls` より前に置く。
  - RP ID は `MY_DOMAIN`。変えると登録済みのパスキーはすべて使えなくなる。dev（`localhost`）と
    本番のパスキーは別物。
  - 登録は管理画面の「パスキー」一覧から。登録済みのパスキーがあるアカウントへの追加は、
    パスキーでログインしたセッションからしかできない（ライブラリの仕様）。パスキーを失くしたら、
    パスワードで入って一覧から古い行を消すと登録し直せる。
  - 登録は API 経由で管理画面の履歴（LogEntry）に残らないので、登録・削除を `streamer/signals.py` が
    `passkey_registered` / `passkey_removed`（`credential_id` · `admin_user_id`）で記録する。
    ログイン成否は django-axes、パスキーの検証失敗は django-otp-webauthn が自分でログに出す。
  - ログイン試行のロック（django-axes、本番だけ有効）はユーザー名と IP の組で効く。IP は
    Cloudflare の `CF-Connecting-IP` から取り、IPv6 は /56 でまとめる（`d_party/client_ip.py`）。
    このヘッダーはクライアントが偽れるので、信頼できるのは Cloudflare を通ったときだけ。
    Cloudflare を通らずに nginx / django へ届く経路（NodePort · Ingress など）を作らない。
    クラスタ内の Pod からは届くので、同居するサービスは信頼している前提。ヘッダーが無いと
    本番では警告を出し、全員が nginx の IP として数えられる（ユーザー名だけのロックと同じ）。
  - テンプレートは Unfold のものをコピーせず、同名で継承してブロックだけ埋める
    （`login.html` の `login_after`）。要素の id は django-otp-webauthn のスクリプトとの契約。
- **CSP**: `settings.py` の `SECURE_CSP_REPORT_ONLY`（今は Report-Only。ブロックはしない）。
  インラインの `<script>` は許していないので、テンプレートに書くときは
  `<script {% csp_nonce_attr %}>` にする。外部のオリジンから読むものを足すなら方針にも足す。

## コマンド

```bash
uv sync
uv run ruff format --check . && uv run ruff check .
uv run mypy .        # settings が env を要求するので CI と同じダミー env を渡す
uv run pytest        # Redis は不要（在室情報は fakeredis）。PostgreSQL は要る（`test_<POSTGRES_DB>` を作って使う）
uv run pip-licenses
docker compose exec django python manage.py close_active_sessions
docker compose exec django python manage.py close_expired_rooms   # --hours で閾値を変えられる
```

コンテナ外で要る env: `SECRET_KEY` `DEBUG` `MY_DOMAIN` `POSTGRES_DB` `POSTGRES_PASSWORD`
`DATABASE_USER` `DATABASE_HOST` `DATABASE_PORT` `DATABASE_ENGINE` `REDIS_HOST` `REDIS_PORT`
`LANGUAGE_CODE` `TIME_ZONE` `D_ANIME_STORE_DOMAIN` `CHROME_EXTENSION_REQUIRED_VERSION`。
Dev Container からは `DATABASE_HOST=localhost` でつながる。

## テストとカバレッジ

- テストは対象のアプリの中に `test_<対象>.py` で置く（`api/tests.py` は API の既存分）。
- WebSocket でルームに出入りする手順（接続 · `create` · `join` · `spectate` · 受け取り · 処理の終わりの待ち ·
  節目のログの絞り込み）は `streamer/testing.py` に 1 か所で持ち、テストのファイルで書き直さない。テストをまたいで残る状態
  （猶予つき削除の予約など）の片付けは `conftest.py` の autouse の fixture に置く。
- 新しく書く · 書き直すテストは、対象の振る舞いごとに `Test<対象>` のクラスにまとめ、クラスとテストに何を保証するのかを
  docstring で書く（streamer の consumer · 同期 · 在室情報のテストはこの形。モジュール直下の関数で書いた既存のテストは、
  書き直すときに合わせる）。入力だけが違う同じ確かめは `pytest.mark.parametrize` にまとめ、`ids` で何の場合かが読めるようにする。
- 「届いていない」「配られていない」は、処理の終わりを待ってから確かめる（`round_trip` · `settled` · 番兵の
  `received_before_*`）。待たずに `receive_nothing` や `drain` の空で確かめると、配信がまだ走っていないだけでも通る。
- `uv run pytest --cov --cov-report=term-missing:skip-covered` で漏れている行と分岐が出る。
- 計測の設定は `pyproject.toml` の `[tool.coverage.*]`。分岐も数え、import されないファイルも
  0% として数える（`source = ["."]`）。
- 計測から外すのは、テストとその支援コード（`factories.py` · `streamer/testing.py` · `conftest.py`）、生成物
  （`migrations/`）、プロセスの起動だけを担うもの（`manage.py` · `gunicorn.conf.py`。起動は
  `Backend / Build` が確かめる）に限る。テストを書けるコードを `omit` や `# pragma: no cover` で
  隠さない。

migration はコミット済み。モデルを変えたときだけ `makemigrations` して生成物をコミットする。

## CI

- `Backend / CI`：ruff · pytest（カバレッジは PR にコメントし、`python-coverage-comment-action-data` ブランチへ保存）· mypy · openapi（`openapi.json` が最新か）· license-check
- `Backend / Build`：hadolint → build → dockle → `check --deploy` → 実 PostgreSQL / Redis で migrate → 起動 → `/api/v1/health` が 200
- `check --deploy` は本番の設定（`DEBUG=0`）で走らせ、警告も落とす（`--fail-level WARNING`）。指摘は設定を直す。
  Django の外（Cloudflare のエッジ）で決まるものだけを `settings.py` の `SILENCED_SYSTEM_CHECKS` に、何が担うかを
  添えて足す（いまは https への転送と HSTS。HSTS はまだどこでも付けていない）。
- linter は ruff に集約する（SAST は `S`、複雑度は `C90`（10）と `PLR09xx`）。taint 解析だけは `Repo / CI` の CodeQL。
- フォーマットは検査のみで、自動コミットはしない。
- pre-commit の設定はルートの `.pre-commit-config.yaml`（`files: ^backend/`）。
