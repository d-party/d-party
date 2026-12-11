import { Fragment } from "react";

/**
 * 短い文（題 · 見出し · 質問 · チャプターの名前）を文節で区切る（区切りに `<wbr>` を入れる）。
 * 置く所の CSS で `word-break: keep-all`（＋ 入らないときの `overflow-wrap: anywhere`）にすると、
 * 区切りと空白でだけ改行する。`word-break: auto-phrase` を持たない WebKit（iPhone の Safari）でも、
 * 語の途中（「サービ/ス」「共/有」）で折れない。
 *
 * ```tsx
 * <h2 className="break-keep wrap-anywhere">{phrases("ルームが", "見つかりませんでした")}</h2>
 * ```
 */
export function phrases(...parts: readonly React.ReactNode[]): React.ReactNode {
  return parts.map((part, i) => (
    <Fragment key={i}>
      {i > 0 && <wbr />}
      {part}
    </Fragment>
  ));
}

/**
 * 題の書き方: 文字列か、文節に区切った配列（`["招待リンクを", "送る"]`）。配列で書いた題は、
 * `phrased()` で描き、置く所に `phrasedClass()`（配列なら `PHRASED_CLASS`）を付ける。文字列の題は、
 * そのまま（`word-break: auto-phrase` などの置く所の指定）で折る。
 * keep-all でも `-` の後ろでは折れるので、「d-party」は `<span className="nw">` で包んで区切りに入れる。
 */
export type PhrasedText = string | readonly React.ReactNode[];

/** 文節で区切った題に付ける class（区切りと空白でだけ折る · 入らなければ中で折る）。 */
export const PHRASED_CLASS = "break-keep wrap-anywhere";

/** 題を置く所に付ける class（配列のときだけ `PHRASED_CLASS`）。 */
export function phrasedClass(text: PhrasedText): string | undefined {
  return typeof text === "string" ? undefined : PHRASED_CLASS;
}

/** 題を描く（配列なら文節で区切る）。 */
export function phrased(text: PhrasedText): React.ReactNode {
  return typeof text === "string" ? text : phrases(...text);
}
