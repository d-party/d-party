import { JetBrains_Mono, Zen_Kaku_Gothic_New } from "next/font/google";

/**
 * サイトの書体（`next/font/google`。ビルド時に取り込み、自前で配信する）。`app/layout.tsx` が
 * `<html>` に `FONT_VARIABLES` を付け、`globals.css` の `--font-sans` · `--font-mono`（Tailwind の
 * `font-sans` · `font-mono`）と `--mono` がこの変数を読む。
 *
 * - 本文 · 見出し: Zen Kaku Gothic New（400 · 500 · 700 · 900）。和文はグリフの範囲ごとに分かれた
 *   ファイルで、使う字の分だけ読まれる。先読みするのはラテン文字の分だけ。
 * - 数字 · 時刻 · 番号: JetBrains Mono（可変ウェイト。`.num` · `font-mono`）。
 *
 * 統計の絵文字（Noto Color Emoji）は使うページだけで読むので、ここではなく `lib/emojiFont.ts`。
 */
export const zenKakuGothicNew = Zen_Kaku_Gothic_New({
  weight: ["400", "500", "700", "900"],
  subsets: ["latin"],
  variable: "--font-zen-kaku",
});

export const jetBrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-jetbrains-mono",
});

/** `<html>` に付ける class（2 つの書体の CSS 変数を定義する）。 */
export const FONT_VARIABLES = `${zenKakuGothicNew.variable} ${jetBrainsMono.variable}`;
