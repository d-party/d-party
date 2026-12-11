import { Fragment } from "react";

/**
 * 短い文（題 · 見出し · 質問 · チャプターの名前）を文節で区切る（区切りに `<wbr>` を入れる）。
 * 置く所の CSS で `word-break: keep-all`（＋ 入らないときの `overflow-wrap: anywhere`）にすると、
 * 区切りと空白でだけ改行する。`word-break: auto-phrase` を持たない WebKit（iPhone の Safari）でも、
 * 語の途中（「サービ/ス」「共/有」）で折れない。
 *
 * ```tsx
 * <h2 className="keep-all">{phrases("ルームが", "見つかりませんでした")}</h2>
 * ```
 */
export function phrases(...parts: string[]): React.ReactNode {
  return parts.map((part, i) => (
    <Fragment key={i}>
      {i > 0 && <wbr />}
      {part}
    </Fragment>
  ));
}
