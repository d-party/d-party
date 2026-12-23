# AGENTS.md — frontend

公開サイト（LP · 利用マニュアル（使い方） · Q&A · 統計 · ルームのロビー · タイマー）。

- Next.js 16（App Router · Turbopack）· React 19 · TypeScript（strict）· Tailwind CSS v4 · shadcn/ui
- primitive と `cn` は `@d-party/ui`。サービスのテーマカラー（`bg-anime-store` など）は
  `@d-party/ui/service-colors.css` を拡張機能と共有する。orval の設定は拡張機能と揃えている。
- 見た目はダーク固定（拡張機能のサイドバーの黒）。色の名前（`--bg` · `--ink` · `--red` など）と、ページが
  組み立てる共通の class（`.wrap` · `.sec` · `.kicker` · `.btn` · `.chip` · `.card` · `.prose` · `.callout` ·
  `.table-wrap` · `.c-…`）は `src/app/globals.css` の頭に一覧がある。ボタンは `.btn .btn-pri` / `.btn-sec` の
  class で書く（React の部品は持たない）。部品の見本は Storybook の `UI/Parts`。
- ページだけの見た目は、その部品の隣の CSS Modules（`*.module.css`）か Tailwind の class に書く。
  CSS Modules は `@keyframes` の名前もファイルごとに閉じる（`globals.css` のキーフレームは参照できない）ので、
  モジュールの動きはモジュールの中にキーフレームを持つ。
- REST クライアントは orval で生成（`../backend/openapi.json` → `src/infrastructure/api/generated/`）。
- 接続先は `src/infrastructure/env.ts`（`NEXT_PUBLIC_*` で上書き、既定 `localhost`）。
  環境変数を読むのはこのファイルだけ。

```
src/
  app/                          ページ（/ · docs/* · stats · qa · privacy · donate · room · anime-store/lobby/[roomId] · dmm-tv/lobby/[roomId] · not-found）
                                + opengraph-image / twitter-image（`/room` の OGP 画像は route handler `room/og-image`）
                                · globals.css（色の名前 · 共通の class · 共通の動き）· layout.tsx（Header · <main> · Footer · 書体）
  components/
    layout/                     Header · Footer（全ページ共通）
    ui/                         ページの共通の部品: PageHead（ページの頭 · PageRule = 頭の終わりの再生バーの罫）· BgGlow（背景の光）·
                                Card · Callout · Prose（読み物の本文）· Table · TextLink（文の中のリンク）· icons（使い回す線画のアイコン）·
                                phrases（短い題を文節で区切る <wbr>。WebKit は word-break: auto-phrase を持たない）
    motion/                     Reveal（スクロールで現れる）· offscreen（画面外でループを止める）· Loop（その入れ物）· countUp（数え上げ）
    landing/                    トップ（Hero · HeroStats（実績）· SyncSign（看板「同期の連鎖」）· Features · HowTo（HowToPlayer）· FinalCta）
    docs/                       利用マニュアルの章立て（chapters.ts）· 目次（ChapterReel）· 章の外枠（DocArticle · DocsNav · DocsReader）·
                                本文の部品（DocsContent）· 画像の一覧（images.ts）
    qa/ privacy/ donate/        Q&A（Faq · Contact）· プライバシーポリシーの目次（Toc）· 寄付の方法（Ways）
    stats/                      StatsDashboard（TotalsPanel · DailyChart · AverageChart · Reactions · Effects。グラフは SVG）
    lobby/                      LobbyView（ロビーの client 部分）· lobbyPage（metadata と Suspense。各ページはこれをルームの指し方（`RoomLink`）付きで呼ぶだけ）
                                · extension（拡張機能との契約）· LegacyProbeView（確認ページ）
                                · LobbyNotice（ロビーと確認ページの画面。状態を受け、確かめている間はローディング、それ以外は
                                  看板（LobbySignal）と題 · 文 · 手順 · ボタン）
    timer/                      TimerView · openTimerPopup
    og/                         OGP カード（OgCard · SiteOgImage · RoomOgImage）· roomImageResponse（ロビーの opengraph-image の本体）
  infrastructure/               env.ts · api/（orval）· ws/timerClient.ts · lobby.ts（ルームの解決）
                                · stats.ts（統計の取得。ページがサーバーで呼び、Promise のまま渡す。統計のページの loadStats と、トップの実績の loadTotals）
  lib/metadata.ts               pageMetadata() · サイト名などの共通値
  lib/links.ts                  外部リンク · ロビー / タイマーのパス
  lib/site.ts                   手で更新する値（インストール数）
  lib/fonts.ts                  書体（Zen Kaku Gothic New · JetBrains Mono。next/font/local）。統計の絵文字は lib/emojiFont.ts
  fonts/                        書体のファイル（Google Fonts から scripts/fetch-fonts.mjs で取り込んだもの。SIL OFL 1.1）
  lib/format.ts                 数と番号の書式（pad2 · formatCount）
  lib/og/                       カードのサイズ · フォント
```

層は内側から `lib/` ← `infrastructure/` ← `components/` ← `app/` で、内側は外側を import しない
（`oxlint.config.ts` の `layerBoundaries` が `no-restricted-imports` で落とす）。

- backend に触るもの（orval のクライアント · WebSocket · 取得の失敗の扱い）は `infrastructure/` に置く。
  画面は orval の生成物を直接 import せず、`infrastructure/lobby.ts`（`Room`）· `stats.ts`（グラフの行の型）が
  出す型を使う。
- `lib/` は backend に触らない値と関数（リンク · 書式 · metadata · 書体 · OGP のカード）。

```bash
pnpm dev              # :3000
pnpm build            # standalone
pnpm api:generate && pnpm typecheck && pnpm lint
pnpm storybook
```

## React の書き方

- React 19 の hook の使い方に合わせる。データの取得を `useEffect` + `useState` で書かない。
  サーバーコンポーネントで取得を始め、await せずに Promise のまま client コンポーネントへ渡し、
  `use()` で読んで `<Suspense>` の fallback にスケルトンを出す（`/stats` の `loadStats` → `StatsDashboard`）。
  拒否された Promise はエラー境界まで飛ぶので、失敗は値（`null` など）で返して画面で分岐する。
  サーバーでの取得には `AbortSignal.timeout` を付ける（backend が応答しないと、その部分がいつまでも届かない）。
- トップは実績のために表示のたびに描く（`connection()`。ビルドには backend が無いので、値を固めない）。
  実績の取得（`infrastructure/stats.ts` の `loadTotals`）は `next: { revalidate }` で Next のデータキャッシュに 5 分置き、
  表示のたびに backend を叩かない（キャッシュするのは 200 の応答だけ）。
- 汎用の hook 集（`react-use` など）は入れない。開閉のような状態は `useState` の関数形の更新で書く。

`next.config.ts` の `agentRules: false` を外さない。外すと `next dev` がこのファイルへ英語のブロックを
書き足し続ける。

`tsconfig.json` の `exclude` の `.next/dev` を外さない。`next dev` が作る `.next/dev/types/validator.ts` は
使わない import を含み、`noUnusedLocals` で `pnpm typecheck` が落ちる（CI は `.next` が無いので通る）。
`include` の `.next/dev/types/**/*.ts` は `next dev` が足し直すので残す。ルートの型の検証は
ビルドの `.next/types` が同じものを持つ。
`exclude` の `oxlint.config.ts` も外さない。ルートの `../oxlint.base.ts` を `.ts` の拡張子付きで import していて
（oxlint は設定を Node の型の取り除きで読むので、拡張子が要る）、型検査に入れると TS5097 で落ちる。

`next.config.ts` の `headers()` が全ページにセキュリティヘッダ（`X-Content-Type-Options` · `Referrer-Policy` ·
`X-Frame-Options: DENY` · `Content-Security-Policy: frame-ancestors 'none'` · `Permissions-Policy`）を付ける。
ページを iframe に入れる用途を作るなら、ここを先に変える。script を縛る CSP はまだ無い（nonce が要る）。
Frontend / Build のイメージの smoke が、ヘッダが付いていることを確かめる。

## 書体

- 本文は Zen Kaku Gothic New、数字 · 時刻は JetBrains Mono（`lib/fonts.ts`）。統計のリアクションの絵文字は
  Noto Color Emoji（`lib/emojiFont.ts`。使うページだけが読む）。ファイルは `src/fonts/` に置いてあり
  （Google Fonts から取り込んだもの。SIL OFL 1.1 · 各ディレクトリの `OFL.txt`）、ビルドが自前で配信する。
  ビルドも実行時も Google Fonts へは取りに行かない。
- `next/font/google` を使わないのは、和文の書体がグリフの範囲ごとのファイル（4 ウェイトで約 500 本）に
  分かれていて、ビルドのたびに一度に取りに行き、キャッシュの無いビルド（`docker build`）では数本が接続に
  失敗してビルドが落ちていたため。
- 和文は Google Fonts と同じ分割のまま置く（ページは使う字の分だけ読む）。ラテン文字の分（`<太さ>/latin.woff2`）
  は `next/font/local` で先読みし、残りは `src/fonts/zen-kaku-gothic-new/zen-kaku-gothic-new.css` の `@font-face`。
  JetBrains Mono はラテン文字の分だけ、絵文字は統計の 5 つが入っている 1 本だけ。
- 書体の版を上げる · 絵文字を足すときは `node frontend/scripts/fetch-fonts.mjs` で取り直す（css も書き直す）。

## 動きと読み込み中の表示

- 動きの約束は `globals.css` の「共通の動き」の頭: 最初の画面は `.enter` · `.enter-fade`（CSS だけ）、
  スクロールで現れるものは `<Reveal>`、無限の動きは画面外で止める（`components/motion/offscreen.ts`。
  ページあたり 6 個まで）、`prefers-reduced-motion` では全部止める。
- 読み込み中は `<Loader>`（`components/ui/Loader.tsx` から使う。本体は拡張機能と共有するので `@d-party/ui/loader`
  （`packages/ui/src/loader/`）にあり、`components/ui/Loader.tsx` がその CSS を読む。`globals.css` からは読まない
  （ローダーを使わないトップなどに、約 1100 行の CSS を載せない））。どの絵にするか · 液の色は、描いた後にクライアントで引く
  （サーバーの HTML とずれないように）。そのため、hydrate されない Suspense の fallback（ページを直接開いて、
  中身がスクリプトより先に届く場合）では絵は出ず、同じ大きさの空きになる。

## ロビー `/room?code=<code>` · `/{anime-store,dmm-tv}/lobby/[roomId]` — 契約

拡張機能と backend の両方と結合しているので変えないこと。

ロビーは 2 通りの URL で開く。ルームの指し方は `lib/links.ts` の `RoomLink`（`{code}` か
`{roomId, service}`）で、ページ · OGP · タイマーのリンクはすべてこれを受ける。

- **コードで開く `/room?code=<code>`**: 共有 URL の形。サービスは URL に無く、backend の応答で決まる。
  `/room/?code=` は Next が `/room?code=` へ 308 で転送する。クエリは `opengraph-image` の規約ファイルへ
  届かないので、OGP 画像は route handler（`/room/og-image?code=`）が返し、`generateMetadata` がその URL を
  `openGraph.images` · `twitter.images` に書く。
- **id で開く `/anime-store/lobby/[roomId]` · `/dmm-tv/lobby/[roomId]`**: これまでの共有 URL。配られた
  URL が残るので、パスも OGP も消さない。パスのサービスとルームのサービスが違えば「見つからない」にする。

`/room` で動かない版の拡張機能（manifest の対象外）は目印を書かない。`/room` は 4 秒たっても
`data-extension-version` が無ければ、id で開くロビーへ `location.replace` で移る。古い版と未インストールの
見分けは、そちらのロビーがこれまでどおり行う（タイマー画面は拡張機能を待たないので、移らない）。

1. 拡張機能の `content-version` が `.chrome_extension_field` の `innerText` に `"true"` / `"false"`
   （v3.0.0 からは設定でそのサービスをオフにしているときの `"disabled"` も）を書く。v3.0.0 からは
   判定より先に `data-extension-version` もすぐ書く。ページはこの要素を必ず描画し、1 秒ごとに読む
   （`components/lobby/extension.tsx`）。拡張機能が hydrate より先に書いても消えないよう、React には
   中身を触らせない（`dangerouslySetInnerHTML`）。古い版は script が動いた時点で一度だけ要素を探すので、
   要素はサーバーで描かれる所に置く。
2. ルームから再生ページの URL への解決は backend の `GET /api/v1/rooms?code=<code>`（コード）か
   `GET /api/v1/rooms/{room_id}`（id）。どちらも同じ形を返し、`redirect_url` が移動先（`infrastructure/lobby.ts`）。
3. `"true"` なら dアニメストアへ移動する。`"false"` か 30 秒無応答なら、「タイマーを見る」と
   「インストール / アップデート」の選択肢を出す。`"disabled"` なら移動せず、「d-party の設定で
   … での利用は無効になっています」と「もう一度開く」を出す（URL はそのままなので、有効にして開き直せる）。

DMM TV のルームも同じ DOM 契約で、再生ページ（`/vod/playback/on-demand/?season=..&content=..&party=join`）へ
解決する。どのページも `LobbyPage` に `link` を渡すだけで、metadata（`noindex`）とルーム別の OGP も
同じ形で持つ。DMM のタイマー画面はまだ無い（`lib/links.ts` の `LOBBY_HAS_TIMER`）ので、DMM のルームでは
`?timer=true` を無視して、拡張機能が無いときの選択肢もインストール / アップデートだけにする
（拡張機能のサイドバーも DMM のルームでは「タイマーのみの URL」を出さない）。

v3.0.0 より前の拡張機能は `/dmm-tv/lobby/*` では動かず（manifest の対象外）、未インストールと区別がつかない。
DMM TV のロビーは 4 秒たっても `data-extension-version` が無ければ、最上位で確認ページ
`/anime-store/lobby/probe?service=dmm-tv&room=<id>` へ移る（content script は最上位のフレームにしか入らない
ので iframe では確かめられない）。このパスは古い版の manifest も対象にしているので、そこで
判定だけが書かれれば古い版（「v3.0.0 以降が必要」と更新を促す）、目印が書かれれば対応版の返事が遅れた
だけなので `?probed=1` を付けてロビーへ戻る（もう確認ページへは送らない）、何も無ければ未インストール。
サービスごとの最初に対応した版は `components/lobby/extension.tsx` の `MIN_EXTENSION_VERSION`。
probe のパスは古い版の manifest に合わせてあるので変えない。

**常設ルームのロビー**（`/room?code=<12 文字>`。`components/lobby/FixedRoomLobby.tsx`）: 常設ルームのコードは
12 文字（ルームは 11 文字）で、URL の形は同じ。ページ（サーバー）が `GET /api/v1/fixed-rooms/{code}` を始め、
client が `use()` で読む。

- 集まりが続いていれば（`live`）、ふつうのロビー（`LobbyView`）に任せる。集まりのルームは常設ルームの状態と一緒に
  届いている（「続きから見る」では、その応答）ので、`LobbyView` の `initialRoom` に渡して引き直させない。拡張機能の
  側は `GET /api/v1/rooms?code=` が常設ルームのコードで続いている集まりのルームを返すので、確認 · 移動 · 古い版の
  退避はそのまま動く。
  `.chrome_extension_field` は `FixedRoomLobby` が描いたものを使い続ける（`LobbyView` の `fieldRef`。作り直すと、
  拡張機能がもう書いた目印と判定が消える）。
- 誰もいなければ（`idle`）、しおり（前回の話 · 位置）と「続きから見る」（`POST /api/v1/fixed-rooms/{code}/session`）。
  始めたら `LobbyView` に任せる。何も読み込まれていなければ（`empty`）、読み込み方と「dアニメストアで選ぶ」「DMM TV で選ぶ」を出して待つ。
  待つ間は、前の読み込みが返ってから 3 秒ごとに読み直し（重ねない。裏のタブでは読まない）、`live` になったら移る。
- 下に「視聴履歴」（`WatchHistory`）を出す。常設ルームの応答に載る最初の 100 件から始め、一番下の目印が画面に近づいたら
  （`IntersectionObserver`。ref コールバックで付け外しする）カーソルで次の 100 件を読み足す（`loadFixedRoomHistory`。読み足した
  ページは Promise のまま持って `use()` で読み、読み込み中は Suspense の行を出す。読めなければ「もう一度読み込む」）。
  最初のページが変わったら（`history_next_cursor` が変わる）読み足した分は捨てる。各行の題名は、その話の再生ページ
  （backend が返す `url`）を別タブで開くリンク。
- 拡張機能の目印が 4 回読んでも無ければ、待ったまま「拡張機能が見つかりません」を出す。
- 名前の横に、オーナーが選んだアイコン（`@d-party/ui/room-icons` の `RoomIcon`。拡張機能と同じ一覧。知らないキーは
  既定の絵）を出す。サイトのアイコンは lucide-react が原則で、react-icons はこれと、利用マニュアルのリアクション · 統計のエフェクトだけ。
- OGP は常設ルームの名前を出し、作品は出さない（作品は替わるので、SNS に残ったカードと食い違わない）。名前は
  誰でも決められる文字なので、`loadOgCardFonts` の `title` を使う。タイマー画面（`?timer=true`）は続いている
  集まりのものだけ。

拡張機能との結合は `d-party.net` か、dev ビルドの拡張機能（`http://localhost/room?code=…` ·
`http://localhost/anime-store/lobby/*`）で確かめる。

## タイマー画面（`?timer=true`）

拡張機能を持たない人向け。backend の `spectate` で WS につなぎ、既存の `video_operation`
ブロードキャストから再生位置を計算する（こちらからは送らない）。観覧へ届くのは `spectate` の応答 · `video_operation`
（操作した人の `user` は付かない）· `server_message`（`room_deleted`）だけ（backend が絞る。入退室 · 一覧 · リアクションは
届かない）。ほかのものを読むようにするなら、backend の `consumers._spectator_view` も変える。初期タイトルはルームの取得 API、
以降は `video_operation.title`。`spectate` の応答の `option` で、最初の操作を待たずに今の位置を出す。
話を移す操作（`next` / `prev` など。一覧は backend の `NAV_HINTS` と契約テストで突き合わせる）は、
押した人の値のまま配られるので読まない。`useSearchParams` を使うのでページを `Suspense` で包む。

`?timer=true&popup=1` は `openTimerPopup(link)` が開く 380×280 の小窓。`TimerView` が
`fixed inset-0` で Header / Footer を覆う。ポップアップがブロックされたら同じタブで開く。

## 利用マニュアル `/docs`

- 「使い方」はこのマニュアルに一本化している。旧 `/usage` のページは廃止した。サイト内のリンクは
  `/docs` を直接指す。
- **暫定の転送**: `/usage` は `next.config.ts` の `redirects` で `/docs` へ **307** で転送している
  （クエリは引き継ぐ）。インストール済みの古い版（v2.14.1 以前）の拡張機能が、ポップアップの
  「情報」タブの「使い方」と初回インストール時に開くページで `/usage` を開くため。
  将来外すので、ブラウザに恒久的にキャッシュされる 308 にはしない。
  - 外す条件: `/docs` を指す版の拡張機能が行き渡ったら。目安は、その版（v2.14.1 の次のリリース）を
    Chrome ウェブストアに出してから 3 か月。
  - 外すときは次も一緒に直す（`/usage` の 307 を確かめている所）。外したあと `/usage` は 404 になる。
    - `next.config.ts` の `redirects`
    - `.github/workflows/frontend-build.yml` の「Check the pages render」
    - `.claude/skills/maintenance/scripts/gates.sh` の `expect_status /usage 307`
    - この節と、`extension/src/infrastructure/env.ts` の `DOCS_URL` のコメント
- 章の並び・タイトル・説明・サムネイルのアイコンと色は `components/docs/chapters.ts` の 1 か所。目次・前後リンク・
  メタデータ・sitemap はここから作る。章を足すときは `app/docs/<slug>/page.tsx` と一緒にここへ足す。
- 画像は `public/img/docs/*.webp`（WebP・2 倍解像度）で、寸法は `components/docs/images.ts` に持つ。
  スクリーンショットはすべて架空のデータ（作品「星降る町の喫茶店」第 3 話、参加者「さくら」（オーナー）
  「たけし」「ゆうき」、2026-11-27 21 時台の JST）で撮る。撮り直すときもこの設定に合わせる。
  アナウンスも架空の文言（`extension/src/manual/fixtures.tsx` の `MANUAL_ANNOUNCEMENTS`）を使う。
- UI はダークモードで撮る（playwright の `colorScheme: "dark"`）。拡張機能はライトの配色も持っているが、
  マニュアルにはライトの画面を載せず、ライト / ダークの切り替えも説明しない。
  拡張機能の画面は extension の Storybook `Manual/*`（`extension/src/manual/`）を、
  ロビーとタイマーは API と WebSocket を playwright の route でモックして撮る。
- 拡張機能の画面（サイドバー・ポップアップ・設定タブ）を変えたら、マニュアルの記述と画像も見直す。

## OGP

- サイト共通（`SiteOgImage`）はビルド時に PNG 化する。ルーム別（`RoomOgImage`）は作品名を引くので動的。
- `next/og`（Satori）の制約で、カードはインラインスタイルと flexbox だけで書く（Tailwind 不可）。
  Storybook の `OGP/*` でそのまま確認できる。日本語フォントは `public/fonts/` から読む。
- フォントは `loadOgCardFonts()` から渡す（`lib/og/fonts.ts`）。読めなければカードを描かずに 500 にする
  （next/og の既定のフォントは日本語を持たず、毎回フォントを取りに行って溜める）。ファイルは 1 度だけ読み、
  Satori の解析のキャッシュ（Buffer がキー）を効かせる。解析済みのフォントは描いた字形を
  捨てないので、描いた文字が一定数を超えたら Buffer を作り直してキャッシュを入れ替える。
  配列は毎回新しく作る（Satori が配列をキーにして足していくため）。
- ルーム名のように誰でも決められる文字列は `loadOgCardFonts(title)` が返す `title` を使う。
  フォントに無い文字を落とし、カードに出る長さで切る（`ogSafeTitle`）。残すと `next/og` が
  Google Fonts から取ってきて、消えないキャッシュに溜める。
- ページが `openGraph` を定義すると、親の `openGraph` は画像ごと置き換わる。そのため
  `pageMetadata()` は `/opengraph-image` と `/twitter-image` を明示している。
- `twitter-image.tsx` は隣の `opengraph-image.tsx` を再 export するだけ。

## Docker

ビルドコンテキストはルート。Next の `outputFileTracingRoot` がワークスペースのルートになるので、
standalone は `standalone/frontend/server.js` + `standalone/node_modules` の形になり、
runner のレイアウトと `CMD` もそれに合わせてある。

## CI

`Frontend / CI`（生成物の drift · typecheck · lint · 整形 · license-check）と
`Frontend / Build`（next build · storybook · イメージを起動してページ疎通）。
