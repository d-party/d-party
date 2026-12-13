import localFont from "next/font/local";

/**
 * 統計のリアクションの絵文字（拡張機能が動画の上に出すのと同じ Noto Color Emoji）。
 *
 * 使うページ（統計）だけが import する。`lib/fonts.ts` と分けてあるのは、同じモジュールに置くと
 * layout から全ページの CSS に入るため。ファイルは Google Fonts の分割のうち、5 つの絵文字が入って
 * いる 1 本だけ（`src/fonts/noto-color-emoji/`。`scripts/fetch-fonts.mjs` で取り込んだ。SIL OFL 1.1）。
 * 絵文字を足したら、その script で取り直す。先読みはしない（`preload: false`）。
 *
 * 使い方: `<span className={notoColorEmoji.className} role="img" aria-label="いいね" title="いいね">👍</span>`
 * （名前は aria-label と title に。読み込みが終わるまでは字を隠す（`display: "block"`）ので、
 * 端末の絵文字が一瞬出て差し替わることはない）。
 */
export const notoColorEmoji = localFont({
  src: "../fonts/noto-color-emoji/reactions.woff2",
  weight: "400",
  display: "block",
  preload: false,
  adjustFontFallback: false,
});
