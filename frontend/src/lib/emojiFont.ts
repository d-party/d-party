import { Noto_Color_Emoji } from "next/font/google";

/**
 * 統計のリアクションの絵文字（拡張機能が動画の上に出すのと同じ Noto Color Emoji）。
 *
 * 使うページ（統計）だけが import する。`lib/fonts.ts` と分けてあるのは、同じモジュールに置くと
 * layout から全ページの CSS に入るため。ファイルはグリフの範囲ごとに分かれていて、描いた絵文字の
 * 分だけ読まれるので、先読みはしない（`preload: false`）。
 *
 * 使い方: `<span className={notoColorEmoji.className} role="img" aria-label="いいね" title="いいね">👍</span>`
 * （名前は aria-label と title に。読み込みが終わるまでは字を隠す（`display: "block"`）ので、
 * 端末の絵文字が一瞬出て差し替わることはない）。
 */
export const notoColorEmoji = Noto_Color_Emoji({
  weight: "400",
  subsets: ["emoji"],
  display: "block",
  preload: false,
  adjustFontFallback: false,
});
