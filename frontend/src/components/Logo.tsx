import { LOGO_PATH } from "./logo-data";

/**
 * d-party のマーク（赤い dp。インラインの SVG）。
 *
 * 名前の文字「d-party」は、マークの横に 1 色（白）で書く。ハイフンだけを赤くしたり、`span` で
 * 包んだりしない（ヘッダー · フッター · トップの看板で同じ）。
 *
 * - 文字と並べるときは飾りなので、`title` を渡さない（読み上げない）。
 * - マークだけで名前を伝えるときは `title="d-party"`（`role="img"` と名前が付く）。
 */
export function Logo({
  title,
  ...props
}: Omit<React.ComponentProps<"svg">, "viewBox" | "children"> & {
  title?: string;
}): React.JSX.Element {
  const a11y = title
    ? { role: "img", "aria-label": title }
    : { "aria-hidden": true as const };
  return (
    <svg viewBox="0 0 1000 1000" {...a11y} {...props}>
      <path fill="#fb2c36" fillRule="evenodd" d={LOGO_PATH} />
    </svg>
  );
}
