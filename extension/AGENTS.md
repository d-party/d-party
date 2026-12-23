# AGENTS.md — extension

dアニメストア・DMM TV のページに注入して同時視聴を実現する Manifest V3 拡張機能。

- TypeScript（strict）· React 19 · rspack（swc）· Tailwind CSS v4 · shadcn/ui
- primitive と `cn` は `@d-party/ui`。`Button` だけ `src/components/ui/button.tsx` に自前で持つ。
- REST クライアントは orval で生成（`../backend/openapi.json` → `src/infrastructure/api/generated/`）。
  生成物はコミットし、CI が差分ゼロを確かめる。

```
src/
  domain/          フレームワーク非依存の型とロジック
    protocol.ts      WS メッセージ型（backend streamer/format.py と 1 対 1）
    fixedRooms.ts    常設ルーム（読み込み先の一覧の並び · 覚えておく常設ルーム · 名前の規則 · 移る先）
    playback.ts      再生状態（タイムライン）の読み方と、同期の閾値（backend streamer/playback.py と対）
    roomSettings.ts  ルーム設定
  application/     ユースケースとポート
    RoomSession.ts   入退室 · 再接続 · メッセージの振り分け。再生の同期は SyncEngine に任せる
    SyncEngine.ts    再生の同期の規則（手元の操作を見つけて送る · ルームの再生状態へ合わせる · 話の切り替え）
    ServerClock.ts   サーバー時刻との差の見積もり（ping / pong）
    ports.ts         PartySocket / PlayerController / SidebarView / Notifier などの境界
  infrastructure/  ws/ · storage/（chrome.storage.sync / local）· api/ · messages.ts · env.ts
  styles/          theme.css（popup・options と Shadow DOM が共有するテーマトークン）· theme.ts（テーマの決定）· sidebar.css
  presentation/    注入先ごとのエントリ
    background/      service worker
    content/store/   作品ページ
    content/party/   プレイヤーページ（サイドバー・プレイヤー・リアクション・トースト（`react/ReactNotifier.tsx`））
    content/dmm/     DMM TV の入口（index.ts。パスで切り替え）· 作品詳細（detail/）· 再生ページ（player/。サイドバー・通知・リアクションは party/ を再利用。
                     unmuteOverlay.ts はミュート解除のオーバーレイの組み立て）
    content/version/ ロビーでのバージョン確認
    popup/           設定 UI（ポップアップ）。パネルは options と共有する
    options/         別タブの設定ページ（options.html）。popup/ のパネルを広く並べる
  manual/          frontend の利用マニュアル（/docs）を撮るための Storybook の場面（Manual/*）。架空のデータだけを使い、
                   ダークモード（prefers-color-scheme: dark）で撮る。Manual/Dmm は DMM TV へ差し込む部品
                   （作品ページのボタン・コントロールバーのボタン・ミュート解除のオーバーレイ）を、同じ目印を
                   持つ架空のページに実物の注入処理で当てたもの
```

`tests/` は `node --test` のテスト。`sync/` は同期のテスト（下の「再生の同期」）、`stats/` は個人の実績の読み書き。

rspack のエントリは `background` · `content-store` · `content-party` · `content-version` ·
`content-dmm` · `content-dmm-player` · `popup` · `options` · `sidebar-style`。ページへ直接当てる CSS は `manifest.json` の `css`（`public/css/`）で
注入し、Shadow DOM 用の CSS（`sidebar-style`）だけをバンドルして実行時に読み込む。
dアニメストアのプレイヤーの本体（`content/party/main.ts`）は、入口の `content/party/index.ts` が設定を読んで
有効なときだけ `import()` する。content script は追加のチャンクを読めないので、rspack の
`output.asyncChunks: false` でこの import を同じファイルに入れている。外さない。
DMM TV は SPA で、サイト内の移動（作品ページ ⇔ 再生ページ）では content script が読み直されない。
`content-dmm`（小さい）を `tv.dmm.com/*` に入れ、作品ページのボタン（`dmm/detail`）はパスで出し分ける。
再生ページの本体 `content-dmm-player`（サイドバー・リアクションの素材で大きい）は manifest に載せず、
再生ページに入ったとき（読み込み時でもサイト内の移動でも）に一度だけ、有効なら background が
`chrome.scripting.executeScript` で入れる。入室したまま再生ページを離れたら退室し（dアニメストアでプレイヤーの
ページを閉じるのと同じ）、離れている間はサイドバーを隠す。

## 約束

- 設定の「d-party の有効化」（`enableAnimeStore` / `enableDmmTv`。既定はどちらもオン）でオフにした
  サービスでは何も出さない（`content/dom/serviceEnabled.ts`）。プレイヤーのページは開いたときに一度だけ
  確かめ、オフなら `main.ts` を読まない（入室中に止めると同期が半端になるので、切り替えは再読み込みで反映）。
  ボタンを差し込むだけのページ（dアニメストアの一覧・DMM TV の作品ページ）は設定に追従し、オフの間は
  `<html class="dparty-off">` で差し込んだ要素を隠す（`public/css/style.css`）。ロビーでは `content-version` が
  `"disabled"` を書き、frontend が「設定で無効になっています」を出してプレイヤーへは移らない。
- レイヤは内側から `domain/` ← `application/` ← `infrastructure/` ← `components/` ← `presentation/` ←
  `manual/` で、内側は外側を import しない。`components/` は注入先（popup · options · content script）が
  共有する部品と Storybook の補助（`storybookChromeMock` · `announcementSamples` · `fixedRoomSamples`）で、注入先に依存しない。
  `oxlint.config.ts` の `layerBoundaries` が `no-restricted-imports` で落とす。React で描くもの
  （トーストの `ReactNotifier` など）は、`ports.ts` の境界を実装していても `presentation/` に置く。
- プレイヤーのページの入口（`content/party/main.ts` · `content/dmm/player/main.ts`）は、ポートの実装を
  つなぐだけにして、2 つに同じものを書かない（`PartySocket` は `PartyWebSocketClient`、`StatsRecorder` は
  `chromeStatsRecorder`、`SettingsProvider` は `contentSettingsProvider`、購読する video のイベントは
  `SyncEngine` の `PLAYER_EVENTS`）。サービスによらない判断（リアクションを自分の画面に出してから送る ·
  禁止のルームでは送らない）は `RoomSession` に置く。
- `application/` は `infrastructure/` を import しない。WebSocket は `ports.ts` の `PartySocket`、
  共有リンクの URL は `RoomSessionDeps.shareLinkFor` で受け取る（`env.ts` の `roomUrl`。create / join の応答の
  `room_code` から `/room?code=<code>` を作る。サービスは URL に載らない）。
- `domain/protocol.ts` は backend の `streamer/format.py` と一致させる。アクション名・
  メッセージの形・`option.paused` / `rate` の文字列表現を変えない。
- `video_operation` には任意の `title` を付ける（通常の操作と 5 秒ごとのハートビートの両方）。
  フロントのタイマー画面がエピソードの切り替えに追従するため。
- **再生の同期**（`SyncEngine`）: 基準はサーバーが持つ**再生状態（タイムライン）**
  （`PlaybackState`: `rev` · `part_id` · `time` · `paused` · `rate` · `at`）。今の位置は
  `time + (サーバー時刻 − at) × rate`（`domain/playback.ts` の `positionAt`）。規則は 2 つだけ。
  1. **送るのは、手元のプレイヤーが「前に見た状態」とも「基準」とも違うときだけ。** 基準はルームの
     再生状態（自分の操作の結果待ちの間は、その操作を当てた見込みの状態）。届いた状態を当てた結果の
     イベントは、基準と同じなので送らない。当てた直後かどうかの時間の窓には頼らない（反映が何秒
     遅れる端末でも同じ）。頼んだ操作（`play` / `pause` / `seek` / `setRate`）は覚えておき、基準が
     その後に変わってから遅れて反映されたものも送らない。反映されたのを見たら忘れる（その後に同じ値へ
     変わるのは利用者の操作。覚えたままだと、利用者の停止を「遅れた反映」と取り違えて再生へ戻す）。
     再生と停止は別々に覚え、同じものは反映を待つ間（5 秒）重ねて頼まない（遅い端末で 2 回目が遅れて
     届くと、間の利用者の操作を打ち消す。dアニメストアのボタンは押すたびに切り替わるので元に戻る）。
     万一すり抜けても、サーバーが今の状態と同じ操作を配らない（backend の `NOOP`）ので、ループにはならない。
  2. **合わせるのは、届いたときではなく、ずれているとき。** 250 ms ごと（とプレイヤーのイベントごと）に
     手元と基準を比べ、違えば直す（速度 → 再生 / 停止 → 位置）。届いた 1 通を取りこぼしても · 当てるのに
     失敗しても · 途中で読み込みが挟まっても、次の周で直る。直らないときは間隔を空ける（連打しない。シークは
     2 → 4 → 8 → 10 秒、再生 / 停止の当て直しは 1 → 2 → … → 30 秒）。シークの上限を短くしているのは、回線の
     詰まりが直った後にずれたまま待つ時間を短くするため（利用者が自分で直そうとシークすると、ルーム全員を
     動かしてしまう）。ただし、シークの結果から「着いた後に再生は進んでいるのに、先読みの上限でも遅れて着く」
     （シークそのものが遅い）と分かった端末は 30 秒まで空ける（何度シークしても合わず、映像が止まるだけ）。利用者が押す「シンク」のボタンは無い（ずれは自動で直る）。位置は再生中 0.5 秒 ·
     停止中 0.1 秒より離れたら（再生中は 300 ms 続いたら）シークする。
     シークにかかる時間は、シークした結果（終わった後に残ったずれ）から端末ごとに覚え、その分だけ
     先へシークする（上限 3 秒）。再生速度は変えない（シークだけで合わせる）。シーク中に今の位置の映像を
     持たなくなる（Chrome は `readyState` を下げる）のは読み込み直しではないので、間隔を元に戻さない
     （戻すと、シークが終わるたびにすぐ次のシークを始める）。
  - 一方通行のゲストが自分で動かした分は送らず、合わせ直しで戻す。シークは利用者が触るたびに間隔を空けずに
    すぐ戻す（触るたびに間隔が延びると、ルームと違う場面に取り残される）。当てたシークの直後 1.5 秒に起きた
    シーク（プレイヤーがキーフレームへ寄せ直す）は、利用者の操作の直後でも除く（戻すたびにまた寄せて続く）。
  - 当てるのは自分より大きい `rev` の状態だけ（届く順が入れ替わっても戻らない）。自分の操作には
    `op_id` · `base_rev` · `at` を付け、結果（`op_result`）が返るまでは届いた状態を当てない（5 秒返らなければ
    サーバーに聞き直す）。受け付けられなかった操作（`rejected` · `noop`）は、手元を基準へ戻す。
  - **手元の操作の見分け方**: 再生 / 停止 / 速度は基準との違い。シークは「再生が進む範囲の外へ飛んだ」かつ
    「基準からも離れている（再生中 1 秒 · 停止中 0.1 秒）」。当てたシークの着地点（±0.25 秒 · 10 秒間。
    その `seeking` を 1 回見た後は、利用者の操作を伴わないものだけ）と、
    当てたシークの直後 1.5 秒に利用者の操作（`navigator.userActivation`）無しで起きたシークは送らない。
    シークバーを動かし続けても、送るのは 1 秒に 1 回（最後の位置は 300 ms 止まったら送る）。利用者の
    操作と分からない変化（自動再生 · サイト側の一時停止。PiP の窓のボタンやメディアキーも、ページには
    利用者の操作と伝わらないことがある）は量を絞る。こちらが当てた直後 10 秒の変化（当てた状態に
    プレイヤーが逆らっているかもしれない）は続けて 4 回 · その後は 10 秒に 1 回、それ以外は続けて 8 回 ·
    その後は 5 秒に 1 回。
  - **動画の終わり**: 最後まで再生して止まったのは `pause` ではなく `ended` として 1 回送る（サーバーは
    動画の長さを知らない。タイムラインも終わりに来ていれば、そこで止まる。通知は出さない）。送るか
    どうかは終わりに着いたときに 1 回だけ決め、止まっていたルームが後から再生に変わっても送り直さない。
    終わりへシークして着いた（シークバーを右端まで動かした）のは `seek` として送る。ルームが
    終わりで止まったとき、まだ再生中で終わりまで 3 秒以内の人は止めずに再生し切る（止めると、ページが
    次の話へ自動で進まなくなる）。ルームが終わり（の手前 0.5 秒）より先にいるときは、その手前までしか
    シークしない（再生中ならそこから自分で見終え、止まっていればそこで止まったままでいる）。再生し終えた
    人は、ルームが手前へ戻ったらシークして付いていく。見終えた動画の再生（頭へ戻る）のように、再生 / 停止と
    シークが同時に起きたら両方を送る（再生 / 停止ではサーバーが離れた位置を採らないので、結果待ちの
    見込みもルームの位置のままにする。`ADOPT_TOLERANCE`）。
  - **入室 · 再接続 · 映像の読み込み直しの直後**（`settling`）は合わせるだけで、送らない（プレイヤーが
    自分で起こす再生開始 · 視聴履歴の位置へのシークで、ルームを引きずらない）。1.5 秒合い続けたら通常へ戻る
    （上限 10 秒。読み込みが終わらない間は戻らない）。
  - **話の切り替え**: 手元の話が変わったら（`switching`）、読み込みを待って `loaded`（`from_part_id` に
    移る前の話）を 1 回送る。成立したら（`applied`）自分の位置と再生 / 停止をルームへ知らせ、先に誰かが
    移していたら（`noop`）合わせる側になり、ルームが別の話へ行っていたら（`rejected`）ルームの話へ移る。
    結果が 5 秒返らず、ルームがまだ元の話にいれば 1 回だけ送り直す。前の 1 通の結果が遅れて `applied` で
    届いたら（送り直した方は `noop` になる）、話を移した本人として扱う。
    ルームの話が手元と違ったら（`navigating`）、`PlayerController.navigate`（DMM TV はページのルーター）で
    移る。移れなければ 6 秒待ち（dアニメストアは `next` / `prev` が届いて自分で進むのを待つ）、ゲストは
    `reloadTo`（`party=join&room_id=` 付きで読み込み直す。30 秒に 1 回まで。`dom/followReload.ts`）、ホストは
    読み込み直さず（権限を失う）トーストで 1 回知らせる。dアニメストアの `next` / `prev` は、送り主と
    同じ話にいるときに当てる（同じ話からの 2 通目は 10 秒当てない。2 人が同時に押しても 1 話だけ進む）。
    合わせている途中 · 話を移している途中でも当て、それで移った先は自分で移ったのと同じに扱う
    （「次の話」を続けて押した人の 2 回目に付いていけないと、ゲストは読み込み直し、ホストは取り残される）。
    利用者が押したときは、どの状態でも知らせる。
  - 時計（`ServerClock`）は入室の応答の `server_time` で仮に合わせ、`ping` / `pong` の往復が最も短かった
    ものから差を見積もる（直近 8 回。入室直後に 3 回、その後は 30 秒 + ゆらぎごと）。最初の `pong` が届くまで
    （上限 2 秒）再生中の位置は合わせない。`pong` の `rev` が手元より進んでいたら、取りこぼしとして
    `sync_request` で聞き直す（5 秒に 1 回まで）。タブが止まっていた · 時計が飛んだ（周期が 2 秒以上ずれた）ら
    見積もりを捨てて測り直す。
  - ルームのタイムラインは、作った人のプレイヤーの状態（`create` の `option`。必ず付ける）から始まる。
    状態が届いていない間は、誰の操作も基準と比べられないので送らない。状態の無いルーム（更新していない
    拡張機能が作り、最初の報告の前に抜けた）でホストになったら、定期報告（`sync`。結果を受け取るために
    `op_id` を付ける）で自分のプレイヤーからタイムラインを始めてもらう（サーバーはホストの操作からだけ始め、
    ゲストの操作は `no_state` で断る）。
  - 操作の通知（`operation_notification`）は、自分の操作が成立したとき（`op_result` が `applied`）に出す
    （dアニメストアも DMM TV も同じ。クリックやキーからは出さない）。話を移した本人がその直後に知らせる
    再生 / 位置（`becomeLeader`。自動再生 · 視聴履歴の位置）は利用者の操作ではないので、通知しない。
  - `SyncEngine` は DOM にもタイマーにも触らない（プレイヤーは `PlayerController`、時刻は `mono` / `clock`）。
    サービス固有のものを入れない。プレイヤーの側（`PlayerControllerDom` · `PlayerControllerDmm`）は
    「読む」と「頼まれた操作をする」だけで、同期の判断を持たない。
  - **テスト**（`pnpm test`。`tests/sync/`）: `node --test` を Node の型の取り除き（type stripping）で直接
    走らせる（依存を足していない。`tests/register.mjs` が `@/` と拡張子の無い import を解決する）。
    `engine.test.mjs` は規則を 1 つずつ、`room.test.mjs` は本物の `RoomSession` を偽のサーバー
    （`fakeServer.mjs`。backend の `playback.decide` と consumer の同期の部分を写したもの。`backend/streamer/testdata/playback_cases.json`
    で同じ結果になることを確かめる）と偽のプレイヤー（反映の遅れ · シークにかかる時間 · 自動再生の制限 ·
    視聴履歴の位置へ飛ぶ · シーク中は今の位置の映像を持たない、を持つ）につないで動かす。`simulation.test.mjs` は 100 人（回線と端末の速さを
    ばらつかせる）で、操作がループしない · 配信が人数に比例する · 流量の上限に掛からない · サーバーが遅い ·
    Pod の入れ替えで全員が再接続する · ばらばらの操作が 1 分続いても、やめたら操作が流れなくなり全員が揃う
    （流れた操作は利用者の操作の数を超えない）、を確かめる。乱数の種は `SYNC_SEED` で変えられる
    （`for s in $(seq 1 30); do SYNC_SEED=$s pnpm test; done`）。規則を変えたら種を変えて回す。
    時間は `mock.timers`（仮想の時計）で進めるので、実時間では 1 秒ほどで終わる。
  - **動いている backend での確認**（`tests/sync/live.mjs`。`pnpm test` には入らない）: 開発環境
    （`dev.sh up`）の本物の Django Channels + Redis へ、本物の `RoomSession` を 100 人分つなぐ（プレイヤーと
    回線の遅れは偽物）。操作 1 回につき配信が人数 − 1 通であること · 何もしない間は操作が配られないこと ·
    全員の位置が揃うこと · `SYNC_LIVE_RESTART="docker restart django"` を渡すと、途中でサーバーを入れ替えても
    全員が再接続して揃い直すことを見る（3〜5 分）。backend の同期（`playback.py` · `consumers.py` の
    `video_operation` · `presence.py` の再生状態）か `SyncEngine` を変えたら走らせる。

    ```bash
    SYNC_LIVE_RESTART="docker restart django" node --import ./tests/register.mjs tests/sync/live.mjs
    ```
- **常設ルーム**（backend の `streamer/fixed_rooms.py`）: ずっと同じ URL（`/room?code=<12 文字>`）で集まれ、
  作品を差し替えられるルーム。1 回ごとの集まりは今までどおりのルームで、拡張機能から見ると「常設ルームに結び付いた
  ルーム」に入っているだけ（同期 · 再接続 · 設定は変わらない）。
  - サイドバーの作成画面の「常設ルームに読み込む」（`sidebar/FixedRoomPicker.tsx`。開いているかは
    `SidebarState.pickingFixedRoom`）で、読み込み先を選んで今の話を読み込む（`RoomSession.createRoom` の
    `fixedRoom`。`create` に `fixed_code` と、鍵があれば `owner_key` を付ける）。一覧はオーナーのもの
    （鍵を付けた `GET /fixed-rooms`）と、入ったことのあるもの（`chrome.storage.sync` の `fixed_rooms_visited`。コードと
    最後に入った時刻だけを 10 件。名前と今の状態は `GET /fixed-rooms?code=` で引く）を、最後に使った順に並べる（`orderFixedRooms`）。content script
    からは background 経由（`fixedRooms` · `fixedRoomCreate`）。見ている人がいる常設ルームへ読み込むときは、
    全員が移動することを確かめてから読み込む。読み込めなければ（`failed_load`）作成画面へ戻す。
  - 入った常設ルームは覚える（`mountSidebar` が `SidebarState.fixedRoom` の変化を見る）。ロビーで常設ルームを
    開いたときも `content-version` が覚える（ロビーの「作品を選ぶ」から来た人の一覧の先頭に、その常設ルームが来る）。
  - 前の集まりにいた人へは `room_moved` が届く。知らせを出し、3 秒後に新しい集まりの再生ページへ移る
    （`RoomSessionDeps.moveTo` → `dom/joinUrl.ts`。サービスが変わることもあるので、ページを読み込み直す）。
    続けて届く `room_deleted` は、もう入室していないので読まない（「ルームが削除されました」を出さない）。
    待っている 3 秒の間に別のルームを作った · 入った · 退室した · DMM TV で再生ページを離れたら、移らない
    （`RoomSession.cancelMove`）。
  - 読み込むときに `create` へ付けるもの（コードと鍵）は `infrastructure/api/fixedRooms.ts` の `loadTargetFor` が作る。
    鍵は、自分がオーナーの常設ルームへ読み込むときだけ付ける。2 つの入口（`party/main.ts` · `dmm/player/main.ts`）は
    これと `dom/joinUrl.ts` の `moveToRoom` をつなぐだけにする。
  - backend との通信の形（snake_case の項目 · 状態コード）は `infrastructure/api/fixedRooms.ts` で閉じ、画面には
    `domain/fixedRooms.ts` の型と成否だけを渡す。画面が backend へのつなぎ方を知らないよう、一覧と作成の口は
    `domain/fixedRooms.ts` の `FixedRoomSource`（設定タブはそれを広げた `FixedRoomsApi`）で受ける。
  - 1 行分の中身（アイコン · 名前 · 状態）は `components/FixedRoomSummary.tsx`、作るフォームの状態と部品は
    `components/FixedRoomCreateFields.tsx`、状態の文言（`describeFixedRoom`）· 失敗の文言は `domain/fixedRooms.ts` に
    1 つだけ持ち、設定タブ · ポップアップ · サイドバーで使い回す（緑の点は、見ている人がいるときだけ）。
  - 常設ルームの集まりでは、共有パネルに常設ルームのアイコンと名前を出し（`setFixedRoom`）、操作タブの「ルームを削除」は
    「今回の視聴を終わる」と言う（常設ルームは残り、しおりから続きを見られる）。
  - オーナーは匿名の鍵（`chrome.storage.sync` の `fixed_room_owner_key`。32 バイトの乱数の base64url）で見分ける。
    初めて常設ルームを作るときに作る（`ensureOwnerKey`）。同期していれば別の端末でも同じオーナーになる。鍵を
    失うと管理はできなくなる（常設ルームは URL で使い続けられる）。キーの名前を変えない。
  - アイコンは react-icons のキー（`FixedRoomOption.icon` · `FixedRoomRef.icon`）で、絵の一覧と描き方は
    `@d-party/ui/room-icons`（frontend のロビーと共有）。選ぶ画面はユーザーのアイコンと同じ `components/IconPicker.tsx`
    （`icons` に一覧を渡す。常設ルームは `accent="amber"`）。一覧 · 共有パネルでは `components/RoomIconTile.tsx` の
    琥珀色の四角に入れて出す。作るとき（設定タブ · サイドバー）は、初めは一覧からランダムに選んだアイコンが付いていて
    （`useFixedRoomCreateForm`）、名前の左のボタンで一覧を開いて選び直せる。変えるのは設定タブの「名前とアイコンを変える」（名前と一緒に「保存」で 1 回だけ送る。書き込みは IP ごとに回数の上限がある）。
  - 画面での呼び名は「常設ルーム」。コード · 保存のキー · メッセージの名前は fixed room のまま（`fixedRooms.ts` ·
    `fixed_room_owner_key` · `fixedRoomCreate`）。
  - 設定タブの「常設ルーム」（`popup/FixedRoomsPanel.tsx` の `layout="page"`）で、作る · 名前とアイコン · 読み込める人 ·
    しおりを外す · 履歴を消す · URL の再発行 · 削除、入ったことのある常設ルームを一覧から外す。
    名前とアイコンを編集している間は、しおりを外す · 履歴を消す · URL の再発行 · 削除を押させない。
    ポップアップ（`layout="popup"`）は一覧（今の状態と URL のコピー）だけで、作る · 変えるは上の「設定タブで作成・管理」から
    設定タブのその項目を開いて行う。ポップアップではタブを開いたときに取りに行く（`forceMount` しない）。
  - 設定タブの項目を開くのは `infrastructure/optionsPage.ts`。`chrome.runtime.openOptionsPage()` は開いていればそのタブへ
    移るだけで `#` の項目を渡せないので、項目を `chrome.storage.session`（`optionsSection`）に置き、設定タブ
    （`OptionsApp`）が開いたとき · 開いている間に読んで、その項目までスクロールする（読んだら消す）。
  - 入力欄のキー操作はページへ渡さない（`FixedRoomPicker` の `keepKeysInside`。スペースで再生 · 停止が切り替わる）。
  - 常設ルームの一覧を取っている間（サイドバーの読み込み先 · ポップアップと設定タブの「常設ルーム」）は、公開サイトのロビーと
    同じ読み込み中の表示（`@d-party/ui/loader` の `Loader`。文言は出さず、読み上げだけ。ポップアップは半分の 80px で、線の太い `md` の姿）を出す。CSS は `sidebar.css` と
    ポップアップ · 設定タブの `styles.css` が `@import "@d-party/ui/loader.css"` する（サイドバーは Shadow DOM の中なので、
    JS から CSS を読み込ませない。Storybook はポップアップの `styles.css` で読む）。
- ルーム設定は create メッセージに含めず、create の後にオーナーが `update_setting` で送る。
  現在値はサーバの `room_setting` で受け取る。一方通行では非オーナーは `video_operation` を送らず、
  リアクション禁止では送信せず自分にだけ表示する（`RoomSession` の `sendReaction` · `sendEffect`。
  入室前は何もしない）。
- サイドバーは初回表示時に background 経由で `/api/v1/health` を確かめる。200 以外なら
  `connectionStatus` を `maintenance` にし、「ルームを作成」ボタンを無効化して「メンテナンス中です」
  のツールチップを出す。メンテナンス中は 30 秒ごとに確かめ直し、通れば `idle` に戻す。
- 同じときに background 経由でバージョン確認（`/api/v1/chrome-extension/version-check`。backend の
  `CHROME_EXTENSION_REQUIRED_VERSION` と比べる）もする。`is_possible: false` なら `SidebarState.updateRequired`
  を立て、「ルームを作成」ボタンを無効化して、上に「拡張機能が最新ではありません」の案内と
  利用マニュアルの更新のしかた（`/docs/troubleshooting#outdated`）へのリンクを出す。確かめるのは 1 度だけ
  （版はページを開いている間は変わらない）で、`resetToCreate` でも消さない。確かめられなかったとき
  （通信の失敗 · backend の設定の誤りの 406 · 応答が 5 秒無い）は止めない（backend が落ちていれば
  ヘルスチェックが止める）。
- ヘルスチェック · バージョン確認の応答の前に「ルームを作成」が押されたら、最初の結果を待ってから作成する
  かを決める（`main.ts` の `createRoomIfAllowed` が `mountSidebar` の `backendChecked` を待つ。上限 5 秒で、
  過ぎたら止めない側に倒す）。待つ間はボタンを無効にして「確認しています…」を出す（`createPending`）。
  DMM TV では、待つ間にサイト内の移動で再生ページを離れていたら作らない。
  入室済みの人 · 招待リンクからの参加は止めない（参加の可否はロビーが判定する）。
- **自動再接続**（`RoomSession`）: 入室後に接続が切れたら（Pod の入れ替え · 回線の瞬断 · スリープ明け）、
  画面は入室中のまま `connectionStatus` を `reconnecting`（黄色の点滅「再接続中」）にして、同じルームへ
  `join` し直す。`create` / `join` の応答で受け取った `resume_token` を付けるので、backend の猶予（60 秒）の
  うちなら同じ参加者（ホストならホストのまま）として戻る。
  - 間隔は 1 → 2 → 4 → 8 → 10 秒 + ゆらぎ（最大 1.5 秒。全員が同時に戻らないように）。切れてから
    75 秒を過ぎて失敗したら打ち切り、これまでの「サーバーとの通信が終了」にする。1 回の試行は 10 秒で
    見切る（応答の無い接続で止まらないように）。戻れても 30 秒もたずに切れるのが 5 回続いたら打ち切る。
  - サーバーが 1008（送った内容を受け付けなかった）か 4001（同じ参加者の別の接続に取って代わられた）で
    閉じたときは再接続しない（`PartySocketHandlers.onClose` の `code`）。
  - 切れている間は何も送らない（ハートビートも止める）。入室が受理される前（最初の接続と再接続の試行中）に
    送れるのは `create` / `join` / `leave` だけ（`RoomSession.send`。接続中の送信は client が溜めて join より先に流すため）。戻ったらホストはハートビートを再開する。
    `join` の応答に載る再生状態（`state`）と `server_time` から、誰でも（ホストも）ルームのタイムラインへ
    合わせ直す。切れている間の手元の操作は送らず、戻ったらルームの状態に戻る。ホストかどうかは `join` 応答の `user.is_host` で決める。
  - `failed_join`（ルームが無くなった · 満員）· `room_deleted` · 自分で退室したときは再接続しない。最初の接続の
    失敗も再接続しない。猶予が切れた後に戻れたときは新しい参加者として入る。
  - `failed_create`（接続元が 1 時間に作れるルームの数を超えた。backend の `ROOM_CREATION_LIMIT`）は、接続の失敗とは
    言わずに「ルームを作った回数が多すぎます」を出して作成画面へ戻す（`RoomSession.handleCreateLimited`）。
  - 再接続中の退室はサーバーへ送れない（つながっていない）。サーバー側では猶予が切れるまで在室者として残る。
    再接続中の操作は送らず、「送信した操作」の通知 · 履歴にも出さない。
  - トークンはメモリにだけ持つ（`chrome.storage` に書かない）。ページを読み込み直したら通常の入室になる。
  - 切断 → 復帰（Pod の入れ替え）は `tests/sync/` の偽のソケットで確かめている。打ち切り · `failed_join` は
    テストが無いので、変えたら手で確かめる。
- ほかの参加者から届くものは、件数に上限を付けて表示する。同時に再生するリアクションは
  `MAX_ACTIVE_REACTIONS`（40。達している間は新しいものを捨てる）、トーストは `MAX_TOASTS`（5。超えたら
  古いものから消す）。backend も接続ごとに送信の回数を抑えている（`backend/streamer/throttle.py`）が、
  受け手の側でもタブが固まらないようにする。
- **エフェクト**（花火など、画面全体に出す演出）はリアクションの一種として扱う。専用の設定は、受け取った
  エフェクトを出すかどうかの「エフェクトを表示」（`hideEffect`）だけ。
  種類の一覧は `domain/effects.ts` が持つ（backend は文字列として配る）。backend の `EffectType`（公開サイトの
  統計に数える種類）と公開サイトの統計の `Effects.tsx` はその写しで、backend の `test_protocol_contract.py` が
  突き合わせる。種類を足すときは 3 つとも足す（backend に無い種類は配るが、統計には数えない。DB の列は choices に
  していないので migration は要らない）。WebSocket の
  action は `effect`。
  - 送るのはコントロールバーの杖のボタン（`PlayerControls.tsx` の `EffectMenu`）から。「リアクションの
    ボタンを表示」をオフにすると一緒に消える。送った後 `EFFECT_COOLDOWN_MS`（5 秒）は選べず
    （backend の上限 `throttle.py` の `effect` と揃える）、その間は文字ではなく、ボタンのまわりと一覧の
    見出しの減っていく輪で示す。
  - リアクション禁止のルームでは送信せず自分にだけ表示する。受け取った側は「エフェクトを表示」が
    オフなら出さず（自分が送ったものは出る。「リアクションを表示」とは別）、知らない種類は捨てる。同時に再生するのは `MAX_ACTIVE_EFFECTS`（3）までで、
    タブが裏にある間に届いたものは捨てる（溜めると、戻った瞬間にまとめて再生される）。
  - 描画は 1 枚の canvas（`content/party/effects/`。`EffectEngine` が粒子、`EffectViewCanvas` が
    大拍手で湧き上がる拍手（リアクションの「拍手」と同じ Lottie を、リアクションの層へ 24 個流す）と、
    プレイヤーへの重ね方（`z-index` はリアクションの層と同じ 5。無いと dアニメストアの再生中に動画の下へ隠れる）と「〜 が 〜 を送りました」）。`prefers-reduced-motion` では画面の揺れを止め、
    全面の光を弱める。
  - 一覧は最前面のレイヤー（Popover API）に出すので、操作しないでいて操作 UI が消えても一緒には
    消えない。開いている間は杖のボタンが見えているかを 200 ms ごとに確かめ、見えなくなったら閉じる
    （`PlayerControls.tsx` の `isShown` · `isOnTop`。消し方はサイトで違うので、`display` · `visibility` ·
    `opacity` · 画面の外 · 切り取り · 上にかぶせる、のどれでも閉じる）。
  - 一覧の CSS は `public/css/player.css` と `dmm-player.css` に同じものを置く。違うのはアクセントの色
    （ボタンのホバー・待ち時間の輪）だけで、サービスのテーマカラー（dアニメストアはオレンジ、DMM TV は黄色）にする。
  - ポップアップと設定タブの「リアクション」には、種類の一覧だけを出す（押せない）。
- 個人の実績（ポップアップと設定タブの「実績」。`domain/personalStats.ts`）は `chrome.storage.sync` にだけ持ち、
  サーバーへは送らない。数えるのは、送れた（`RoomSession.send` が true）標準のリアクションとエフェクトだけ
  （入室前 · 再接続中 · 送信の失敗 · リアクション禁止のルームでは数えない）。エフェクトの数は `personal_stats` の
  中ではなく別のキー `personal_stats_effects` に持つ。エフェクトを数える前の版は `personal_stats` を知っている
  項目だけで書き戻すので、同期している別の端末にその版が残っていると、中に入れた数が消えるため。項目を足すときも
  同じ理由で別のキーにする。どちらのキーも名前を変えない。
  - `personal_stats_effects` は `{ since, byType }` で、`since` は `personal_stats` の写し。旧版のリセットは
    `personal_stats` だけを戻す（`since` が null になる）ので、`since` が食い違ったエフェクトの数は 0 として読む。
  - 書くのは値が変わったキーだけ（`ChromePersonalStatsRepository.mutate`）。同期はキーごとに最後の書き込みが
    残るので、変わっていないキーを手元の古い写しで書き戻すと、別の端末で数えた分が消える。
- React の hook は React 19 の使い方に合わせる。
  - `chrome.storage` のような外のストアは `useEffect` + `useState` で購読せず、
    `components/storageStore.ts` の `createStorageStore` を `useSyncExternalStore` で読む
    （設定 `useSettings` · 個人統計 `usePersonalStats` · 閉じたお知らせ · content script の
    `contentSettings`）。最初の購読で読み出しと監視を始め、購読が無くなったら初期値へ戻す。
    書き込みは手元の値を先に変え（`set`）、拒まれたら `reload` で保存されている値へ戻す。
  - 取得は `use()` で待ち、呼ぶ側を `<Suspense>` で包む（アナウンス）。Promise は描画のたびに
    作らない（`load` ごとに 1 度だけ取る）。Context は `use(Context)` で読み、`<Context value>` で渡す。
- コピーできたことは、緑のチェックと「コピーしました」で知らせる（`components/CopyFeedback.tsx`。`useCopy` · `CopiedLabel` ·
  読み上げの `CopiedAnnouncement`）。押すとツールチップが閉じるので、ツールチップの文言を替えるだけにしない。
  アイコンだけのボタン（常設ルームの一覧）は、ボタンの上に緑の吹き出しを出し（Radix の `Tooltip` を開いたままにする）、
  URL の欄（サイドバーの共有パネル）は欄の中を替える。吹き出しとチェックが出るときの小さな弾みは `theme.css` の
  `animate-pop-in`。URL の欄は、色をその場で替え、光の帯を右から左へ一度だけ走らせる（`animate-copied-sweep`）。
  URL と「コピーしました」は両方置いたままにして透明度で入れ替え（「コピーしました」は右から寄って出る）、
  戻るときも同じ動きで戻す。動きはどれも `motion-safe:` で付け、動きを減らす設定では出さない。
  `CopiedLabel` 自体は動きを持たない（出方は使う側が決める）。
- 共有パネルの「タイマーのみの URL」は共有リンクに `timer=true` を足したもの（`/room?code=<code>&timer=true`）。
  タイマー画面は dアニメストアのルームにしか無い。共有リンクからはサービスが分からないので、DMM TV では
  `mountSidebar` に `service: "dmm-tv"` を渡し、共有の文言もそこから決める（`SharePanel` の `SHARE_SERVICES`）。
- 設定 UI はポップアップ（`popup.html`）と設定タブ（`options.html`、manifest の `options_ui`）の 2 つ。
  設定タブはポップアップのヘッダー右上の歯車のボタン（`chrome.runtime.openOptionsPage()`。開いていれば
  そのタブへ移る）と、ツールバーのアイコンの右クリック →「オプション」から開く。設定タブは 5 つの
  項目を上から順に並べた 1 枚のページで、左のメニュー（狭い画面では上に固定）を押すとその項目まで
  スクロールし、表示している位置に合わせて選択が移る（`options/useScrollSpy.ts`。押した項目は、
  最下部で上端まで届かなくても次に利用者がスクロールするまで選択したままにする）。表示中の項目は
  URL の `#` に持つ。キーボードのフォーカスはスクロールでは動かさない。どちらも `popup/` のパネルと `tabs.ts` の `TABS` を使い、`layout`（`popup` /
  `page`）で変えるのはセクションを畳むかどうかだけ（常設ルームだけは別で、ポップアップは一覧だけにしている。上の「常設ルーム」）。幅に応じた並べ方は設定タブの `@container` に
  対するコンテナクエリ（`@lg:` など）で書く。ポップアップにはコンテナが無いので当たらない。
- 初回インストール時に開くページとポップアップ「情報」タブの「使い方」は、公開サイトの利用マニュアル
  （`DOCS_URL` = `/docs`）。開いたかどうかの記録は `chrome.storage.local` の `usagePageOpened`
  （旧 `/usage` の頃の名前）。キーを変えると既存の利用者にもう一度開くので変えない。
- アナウンス（`components/Announcements.tsx`）はポップアップではタブの上、設定タブとサイドバーでは
  ヘッダーの下に出す。ポップアップと設定タブは backend を直接、content script は background 経由
  （`{ type: "announcements" }`）で取る。どちらも orval のクライアントの引数で
  `extension_version`（manifest の `version`）を送り、配信対象のものだけを受け取る（取れない
  環境では付けない）。取得の失敗は空として扱い何も出さない。出すのは閉じていないうちの先頭
  （backend の並びで開始が一番新しいもの）の 1 件だけ。× で閉じた ID は
  `chrome.storage.local` の `dismissedAnnouncementIds` に残し、どこでも二度と出さず、次の 1 件を繰り上げる。
  見た目は控えめなテキスト行で、重要（`warning`）は色だけに頼らず警告アイコンと「重要」の文字で
  お知らせ（`info`）と区別する。
  - 本文の `[テキスト](URL)` は `domain/announcementText.ts` が読み、React の `<a>` とテキストで
    組む（`dangerouslySetInnerHTML` は使わない）。リンクにするのは `https://` の URL だけで、
    規則は backend の `announcements/links.py` と同じ。満たさないものは書いたままの文字で出す。
    `<a>` は `target="_blank"` と `rel="noopener noreferrer"` で新しいタブに開く。

## ビルドと読み込み

`extension/` で走らせる（ルートからは `pnpm --filter d-party-chrome-extension run <script>`）。

```bash
pnpm build          # localhost（http / ws）向け → dist/
pnpm build:prod     # d-party.net（https / wss）向け。manifest から localhost の権限を除く
pnpm dev            # rspack --watch
pnpm api:generate && pnpm typecheck && pnpm lint
pnpm test           # node --test（再生の同期 tests/sync/ · 個人の実績 tests/stats/）
pnpm storybook      # :6006
```

接続先はビルド時の `D_PARTY_ENV` を `DefinePlugin` がリテラルに置き換える（`src/infrastructure/env.ts`）。
`chrome://extensions` の「パッケージ化されていない拡張機能を読み込む」で `dist/` を選ぶ。

対象ページ:

- `https://animestore.docomo.ne.jp/animestore/*`（プレイヤーは `sc_d_pc`。旧ドメインの `anime.dmkt-sp.jp` は名前が引けず、
  ページが開かないので対象にしない）
- `https://tv.dmm.com/*`（`content-dmm` が作品ページのアイコンを出し、再生ページでは本体 `content-dmm-player` を
  background に入れてもらう）
- `https://d-party.net/room?*`（コードで開くロビー）と `https://d-party.net/{anime-store,dmm-tv}/lobby/*`
  （id で開くロビー）（dev は `http://localhost/...`。移行先の
  `https://d-party.u-not.app/...` も、権限の承認を 1 回で済ませるため先に入れてある）。`content-version` は
  `.chrome_extension_field` に、まず `data-extension-version`（v3.0.0 から。DMM TV 対応版の目印）をすぐ書き、
  次に判定（`"true"` / `"false"` / 設定でそのサービスがオフなら `"disabled"`）を書く。
  `/room` の URL にはサービスが無いので、`GET /api/v1/rooms?code=` でルームのサービスを引いてから
  オフかどうかを見る（引けなければ確かめない。ルームが無ければページは移動しない）。
  `/anime-store/lobby/probe` は、DMM TV のロビーが目印を見られなかったときに最上位で移ってくる確認ページ。
  v3.0.0 より前の版は `/dmm-tv/lobby/*` で動かない（content script は最上位のフレームにしか入らないので
  iframe では確かめられない）が、このパスでは判定だけを書くので「入っているが古い」と分かる。
  `content-version` の match からこのパスが外れないようにする

### DMM TV の DOM との契約

DMM TV は Next.js の SPA で、要素は Tailwind のユーティリティクラスだけで組まれている（版で変わる）。
content script は役割の分かる属性だけを頼りにする。セレクタは `content/dmm/player/main.ts` の
`SELECTORS` と `PlayerControllerDmm.ts` の `VIDEO_SELECTORS` · `TITLE_SELECTORS`、
`dom/dmmPartyButton.ts` の `findActionRow` に集約してある。実ページの HTML を保存して照らし合わせる。

| 役割 | 目印 |
| --- | --- |
| 主プレイヤー | `video[aria-label="OnDemandPlayerV2"]`（`#vodWrapper` の中。MSE の blob） |
| プレイヤー全体（サイドバーの右寄せ・リアクションの重ね先） | `#vodWrapper` |
| 操作ボタンの差し込み先 | `button[name="再生・停止を切り替えるボタン"]` のセル `div.group` が並ぶ `div.grid.grid-flow-col` の末尾 |
| 話数名 | 上部コントローラの `[class~="grid-area-title"]`。無ければ `#detail-header [role="heading"]` |
| 作品名 | `#detail-header span.mr-xs`（1 つ目）。どちらも無ければ `document.title` の `話数名 | 作品名 (アニメ/2022年)｜…` を読む |
| 「パーティー作成」アイコンの行 | `button[aria-label="お気に入りボタン"]` / `[aria-label="シェアボタン"]` が並ぶ `div.grid` |
| 再生ページ | `/vod/playback/on-demand/?season=…&content=…`。詳細は `/vod/detail/?season=…&content=…` |

- エピソードは `season/content` を `part_id` に載せる（backend の `Service.to_meta` が分解して `Room.meta` に持つ）。
- 話の切り替え（「次のエピソード」・エピソード選択）は SPA の遷移で、URL と video 要素が置き換わる。
  `syncWithDom` が video のイベント・操作ボタン・サイドバーの配置・話数名を付け直す。URL が先に変わり、
  video 要素も `currentSrc` も前のままの間は、前の話の映像なので「読み込めていない」として読む
  （`player/episodeVideo.ts`。前の話の位置を次の話のものとしてルームへ知らせない。同じ要素 · 同じ src の
  まま次の話を流すプレイヤーだったときのため、10 秒たったら信じる）。
  ルームの話が手元と違ったら、その話へ移る（`SyncEngine` の `navigating`。上の「再生の同期」）。移るのは
  ページ自身のルーター（`PlayerControllerDmm.navigate` → `spaNavigate` → background の `chrome.scripting`、
  MAIN world で `window.next.router.push`）で、接続とホストの権限を保つ。ルーターが無いときだけ、ゲストは
  `party=join&room_id=` 付きで読み込み直し、ホストは移らない。

dアニメストアの `content/party/main.ts` との対応。DMM で足りないものを足すときはここを更新する。

| dアニメストア | DMM TV |
| --- | --- |
| 手元の操作は video のイベントとプレイヤーの状態から見つける（`SyncEngine`）。操作の通知（`operation_notification`）は、操作が成立したとき（`op_result` が `applied`）に出す | 同じ |
| 話を移すボタン（`next` / `prev` など）を押したら、同じ話にいる人へ知らせ、受けた側は同じボタンを押して進む。進んだ先で最初に読み込み終えた人の `loaded` がルームの話を移し、追い付けなかった人（ゲスト）はルームの話へ読み込み直す | ルームの話が手元と違ったら、ページのルーター（`window.next.router`。background が `chrome.scripting` の MAIN world で呼ぶ）でその話へ移り、接続とホストの権限を保つ。ルーターが無いゲストは `party=join&room_id=` 付きで読み込み直し、ホストは移らずにトーストで知らせる。通知は出さない |
| 手元の話が変わったら、読み込みを待って `loaded`（移る前の話を `from_part_id` に載せる）を送る。ルームがその話から移るのは最初の 1 通だけ | 同じ。話を変えた本人は、DMM が視聴履歴の位置へ飛ばしたあとの位置をルームへ知らせる（`SyncEngine` の `becomeLeader`）。追従した人は自分の視聴履歴の位置へ飛んでも送らず、ルームの位置へ合わせる |
| 入室前にプレイヤーを温める（`primePausedOverlay`）。入室直後は `SyncEngine` の `settling` の間、合わせるだけで送らない | DMM は視聴履歴の位置から再生を始める。その自動の `seeking` / `playing` を送ると全員を引きずるので、入室 · 追従 · 読み込み直しの直後は同じく `settling` の間（ルームの状態に 1.5 秒合い続けるまで、上限 10 秒）送らない。再生できるようになる前に届いた状態は、読み込みが終わった周で当たる |
| `?party=create` / `join` は URL だけで決まる | 通常視聴の再生ページにも「パーティールームを作成」を出し、その場でサイドバーを開く（URL は変わらない）。全画面の戻しは URL ではなく直前の表示状態で判断する |
| 全画面中はサイドバーを隠す | 同じ |
| join 前にミュートで再生 → 停止してプレイヤーを温める（`primePausedOverlay`） | ロビーから来たゲストは未操作なので音ありの `play()` が拒まれる。`PlayerControllerDmm.play` がミュートで再生を始め、画面全体の半透明オーバーレイ（`showUnmuteOverlay`。「一度クリックしてください」）を出す。オーバーレイへのクリックかキー操作でミュートを戻して sync し直す。ページのどこかをクリックさせると DMM のプレイヤーに届いて一時停止するので、オーバーレイが操作を受け止める |
| 一覧の各話に「別タブで再生」「パーティールームを作成」、詳細モーダルに「別タブで視聴する」 | 作品ページ（`/vod/detail`）のお気に入り・シェアの行に「パーティールームを作成」だけ。話ごとのボタンは無い |
| ユーティリティ設定（別タブで開く・PiP）・タイマー画面 | 無い（設定では「dアニ」のバッジで示す） |

DMM TV は、保存した再生ページで content script まで動かして確かめられる（`scripts/dmm-saved-page.mjs`）。
保存した HTML を `https://tv.dmm.com/vod/playback/on-demand/` として偽装配信し、dev ビルドの `dist/` を
読み込んだ headless Chromium でホストのルーム作成・サイドバーの折りたたみ・ロビー経由のゲストの参加まで
通し、スクリーンショットを残す。backend は `docker compose up -d` の localhost を使う。動画は blob なので
再生の同期だけは見られない。

```bash
pnpm build && node extension/scripts/dmm-saved-page.mjs "<完全保存した再生ページ.html>" /tmp/dmm-out
```

content script の DOM 操作は、dアニメストア・DMM TV の実ページ（視聴には契約が要る）でしか最終確認できない。
実ページから localhost の backend へつなぐには `chrome://flags/#block-insecure-private-network-requests`
を Disabled にする。

## リアクション素材

アニメーションは Google Noto Emoji（Apache-2.0）の Lottie。既定 5 種とエクストラ最大 200 種を
`src/presentation/content/party/react/reactions/lottie/` に同梱する。エクストラを静的 import
しているので `content-party` は十数 MB になる。静的アイコンは react-icons と lucide。

## テーマ

拡張機能の UI は**ダーク固定**（公開サイトと同じ）。OS の prefers-color-scheme には従わない。

- テーマは `data-theme` 属性で表す。どれにするかは `src/styles/theme.ts` の `resolveTheme()`
  だけが決め（今は常に `"dark"`）、`applyTheme(root)` が属性を付ける。
- 属性を付ける場所: popup と options は `<html>`、サイドバーとトーストは shadow root の中のマウント先、
  Storybook は `.storybook/preview.ts` で `<html>`。shadow tree のセレクタはホストより外を見られない
  ので、Shadow DOM ではホストではなく中の要素に付ける。新しく React のルートを作ったら
  `applyTheme()` を呼ぶ。
- トークン（`src/styles/theme.css`）はダークが既定（`:root, :host`）で、`color-scheme: dark` も
  ここで効かせる。ライトのトークンは `[data-theme="light"]` の下に残してあり、今はどこにも当たらない。
  トークンを足すときは両方のブロックに足す。サービスのテーマカラー（`bg-anime-store` · `bg-dmm-tv`）は
  テーマによらないので、frontend と共有する `@d-party/ui/service-colors.css` に置く。
- `dark:` バリアントは `@custom-variant dark` でテーマ属性に従わせてある（`[data-theme="light"]`
  の下に無ければダーク）。トークンで書けない色（`text-amber-700 dark:text-amber-400` など）は
  ライト用を素のクラス、ダーク用を `dark:` に書く。ライトを使わない今も両方書いておく。
- 次はテーマの対象外で、色を固定している。
  - ダーク前提の固定色: トースト・リアクションのバッジ・ポップアップ・設定タブ・サイドバーのヘッダー・
    サイドバーを開くタブ。
  - ページへ直接当てる `public/css/`: 作品ページのボタンはページの明るい配色に、プレイヤーの
    ボタンは黒いコントロールバーに合わせる。

ライトを足すとき:

1. `resolveTheme()` を設定（`domain/settings.ts`）や `matchMedia("(prefers-color-scheme: light)")`
   に従わせる。設定の変更やシステム設定の変化に追従するなら、そのときに `applyTheme()` を呼び直す。
2. `[data-theme="light"]` のトークンを見直し、固定色を持つ UI と `dark:` の無い固定色を確かめる。
3. Storybook の preview でテーマを切り替えられるようにする（toolbar の globals など）。

## ストアの掲載物

Chrome ウェブストアに登録する画像と文章は `store/` に置き、デベロッパーダッシュボードへは手で登録する。

- `store/listing.md`: 説明文・権限の正当性・画像の一覧と条件。権限を足したら正当性も書いてダッシュボードに
  登録する（無いと Release の公開が `Publish condition not met` で失敗する）。
- 画像は `store/src/` の HTML テンプレートから作る。UI の部分は Storybook の Manual/Player の場面から撮るので、
  サイドバーやプレイヤーの見た目を変えたら作り直す。

```bash
pnpm --filter d-party-chrome-extension run build-storybook
node extension/store/src/render.mjs   # extension/store/*.png を書き、寸法とアルファの有無を確かめる
```

## CI

`Extension / CI`（生成物の drift · typecheck · lint · 整形 · test · license-check）と
`Extension / Build`（build:prod と manifest の参照先の実在確認 · zip · storybook）。
