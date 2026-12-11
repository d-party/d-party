import localFont from "next/font/local";

import "@/fonts/zen-kaku-gothic-new/zen-kaku-gothic-new.css";

/**
 * サイトの書体。`app/layout.tsx` が `<html>` に `FONT_VARIABLES` を付け、`globals.css` の
 * `--font-sans` · `--font-mono`（Tailwind の `font-sans` · `font-mono`）と `--mono` がこの変数を読む。
 *
 * ファイルは `src/fonts/` に置いたもの（Google Fonts から `scripts/fetch-fonts.mjs` で取り込んだ。SIL OFL 1.1）。
 * ビルドはネットにつながず、ここにあるファイルだけを使う（`next/font/google` は、ビルドのたびに和文の
 * 約 500 本を一度に取りに行き、キャッシュの無いビルドでは接続に失敗して落ちることがあった）。
 *
 * - 本文 · 見出し: Zen Kaku Gothic New（400 · 500 · 700 · 900）。Google Fonts と同じく、グリフの範囲ごとに
 *   分かれたファイルで、使う字の分だけ読まれる。ラテン文字の分はここ（`next/font/local`。先読みし、届く
 *   までの代わりの書体の字面も合わせる）、ほかの分は `zen-kaku-gothic-new.css` の `@font-face`。
 *   `globals.css` の `--font-sans` が「`--font-zen-kaku`（ラテン文字の分）→ `"Zen Kaku Gothic New"`（ほかの分）」
 *   の順に並べる。
 * - 数字 · 時刻 · 番号: JetBrains Mono（可変ウェイト。`.num` · `font-mono`）。ラテン文字の分だけ。
 *
 * どちらも、届くまでの代わりの書体の字面合わせ（`adjustFontFallback`。`local(Arial)` の `@font-face` を
 * 変数の 2 つ目に足す）は使わない。その face は範囲を持たないので、ラテン文字の分に無い字（→ ← ∞ ♥ など）を
 * Arial が先に描き、和文の分（`"Zen Kaku Gothic New"`）や本文の書体へ届かなくなる。
 *
 * 統計の絵文字（Noto Color Emoji）は使うページだけで読むので、ここではなく `lib/emojiFont.ts`。
 */

const zenKakuGothicNew = localFont({
  src: [
    { path: "../fonts/zen-kaku-gothic-new/400/latin.woff2", weight: "400" },
    { path: "../fonts/zen-kaku-gothic-new/500/latin.woff2", weight: "500" },
    { path: "../fonts/zen-kaku-gothic-new/700/latin.woff2", weight: "700" },
    { path: "../fonts/zen-kaku-gothic-new/900/latin.woff2", weight: "900" },
  ],
  display: "swap",
  // Google Fonts の `latin` の範囲（`latin.woff2` が持つ字。font loader の値は直に書く決まり）。
  declarations: [
    {
      prop: "unicode-range",
      value:
        "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD",
    },
  ],
  adjustFontFallback: false,
  variable: "--font-zen-kaku",
});

const jetBrainsMono = localFont({
  src: "../fonts/jetbrains-mono/latin.woff2",
  weight: "100 800",
  display: "swap",
  adjustFontFallback: false,
  variable: "--font-jetbrains-mono",
});

/** `<html>` に付ける class（2 つの書体の CSS 変数を定義する）。 */
export const FONT_VARIABLES = `${zenKakuGothicNew.variable} ${jetBrainsMono.variable}`;
