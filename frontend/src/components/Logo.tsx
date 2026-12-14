import { LOGO_PATH } from "./logo-data";

/**
 * d-party のマーク（赤い dp。インラインの SVG）。
 *
 * 名前の文字「d-party」は、マークの横に 1 色（白）で書く。ハイフンだけを赤くしたり、`span` で
 * 包んだりしない（ヘッダー · フッター · トップの看板で同じ）。
 *
 * いつも名前の文字と並べて使うので、飾りとして読み上げない（`aria-hidden`）。マークだけで名前を
 * 伝える所を作るなら、`role="img"` と `aria-label="d-party"` を付けられるようにする。
 */
export function Logo(
  props: Omit<React.ComponentProps<"svg">, "viewBox" | "children">,
): React.JSX.Element {
  return (
    <svg viewBox="0 0 1000 1000" aria-hidden {...props}>
      <path fill="#fb2c36" fillRule="evenodd" d={LOGO_PATH} />
    </svg>
  );
}
