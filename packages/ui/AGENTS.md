# AGENTS.md — @d-party/ui

extension と frontend が共有する shadcn/ui プリミティブ。消費側は
`import { Tabs, cn } from "@d-party/ui"`（barrel は `src/index.ts`）。

- 新しい shadcn コンポーネントは、片方でしか使わないものも含めてここへ置く。
- `Button` だけは置かない。両アプリでスタイルが違う。拡張機能は自前の
  `src/components/ui/button.tsx`（hover の浮き上がりと押し込みの演出）を持ち、frontend は React の部品を持たず
  `globals.css` の `.btn .btn-pri` / `.btn-sec` の class で書く。
- `lib/portalContainer.ts` は Shadow DOM 内での Radix portal の出し先（tooltip が使う）。
- `src/roomIcons.tsx`（`@d-party/ui/room-icons`）は常設ルームのアイコンの一覧（react-icons の Font Awesome 6）と、
  キーから描く `RoomIcon`。拡張機能（選ぶ画面 · 一覧 · 共有パネル）と frontend（ロビー）が読む。barrel には入れない
  （react-icons をアイコンを描く画面だけに読ませる）。キーを消す · 名前を変えると保存済みの常設ルームが既定の絵になる
  ので、足すだけにする。既定（`DEFAULT_ROOM_ICON`）は backend の `DEFAULT_FIXED_ROOM_ICON` と同じ
  （`backend/streamer/test_protocol_contract.py` が突き合わせる）。
- `src/loader/`（`@d-party/ui/loader`）は読み込み中の表示 `Loader`（パーティーのグラス。乾杯 · 注ぐ · シャンパンタワーから
  表示のたびに 1 つ）。frontend（ロビー · 統計 · タイマー）と拡張機能（サイドバーの読み込み先 · ポップアップと設定タブの常設ルームの一覧）が使う。
  見た目は `src/loader/loader.css`（`@d-party/ui/loader.css`）で、拡張機能のサイドバーは Shadow DOM の中なので、
  CSS Modules にせず、class とキーフレームの名前に `dpl-` を付けた素の CSS にしている。`Loader.tsx` は CSS を
  読み込まず、使う側が読む（frontend は `components/ui/Loader.tsx` · 拡張機能は `sidebar.css` とポップアップ · 設定タブの `styles.css`）。
  CSS Modules と違って名前の対応をビルドが確かめないので、`extension/tests/ui/loaderCss.test.mjs` が、`animation` の指す
  キーフレームと TSX の使う class が `loader.css` にあることを確かめる。
  barrel には入れない（使う画面だけが読む）。動きを減らす設定 · 画面の外（`data-idle`）で止める規則も `loader.css` が持つ。
  大きい表示 · カードの中の絵の大きさは、外側の要素の `--dpl-art-size` で変えられる（拡張機能のポップアップは `md` を 80px で出す）。
- `src/service-colors.css` は対応サービスのテーマカラー（dアニメストアのオレンジ `anime-store`・
  DMM TV の黄色 `dmm-tv`）。Tailwind の `@theme` なので `bg-anime-store` などで使える。
  extension の `theme.css` と frontend の `globals.css` が `@import "@d-party/ui/service-colors.css"` する。

## ビルド成果物を持たない

TypeScript のソースのまま公開し、消費側がトランスパイルする。次のどれかを外すと壊れる。

| 消費側 | 必要な設定 |
| --- | --- |
| extension | rspack。symlink の実パスが `node_modules` の外なので、ローダの `exclude` に当たらない（設定不要） |
| frontend | `next.config.ts` の `transpilePackages: ["@d-party/ui"]` |
| Tailwind v4 | 4 つの CSS エントリに `@source`（`extension/src/presentation/popup/styles.css` · `extension/src/presentation/options/styles.css` · `extension/src/styles/sidebar.css` · `frontend/src/app/globals.css`）。無いとクラスが purge される |
| frontend/Dockerfile | `packages/ui` の manifest とソースをコンテキストへコピー |

## Storybook

両アプリの `.storybook/main.ts` がここの story も拾う。どちらも今はダーク固定で、それぞれの
テーマトークン（`extension/src/styles/theme.css` · `frontend/src/app/globals.css`）で描かれる。
primitive に `dark:` を書くと、拡張機能では `data-theme`、サイトでは prefers-color-scheme
（Tailwind の既定）に従い、効き方が揃わない。色はトークンで書くこと。story はフレームワークに縛れないので
`@storybook/react` から型を取る（extension · frontend の `oxlint.config.ts` は `@storybook/react` の import を禁じているが、
ここの `oxlint.config.ts` は禁じていない）。
