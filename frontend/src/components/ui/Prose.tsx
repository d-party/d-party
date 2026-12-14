import { cn } from "@d-party/ui";

/**
 * 読み物の本文（プライバシーポリシー · 使い方の章 · Q&A の答え）。最大 760px。中に素の要素を書けば
 * 形が付く: `h2`（上に罫と赤い区間）· `h3` · `p` · `ul` / `ol`（番号は等幅の 01 02 …）· `a`（赤い下線）·
 * `strong` · `code` · `pre` · `hr`、それと `<Callout>` · 表（`.table-wrap`）。class は `globals.css` の `.prose`。
 *
 * ```tsx
 * <Prose>
 *   <h2 id="collect">2. 取得する情報と利用目的</h2>
 *   <p>…</p>
 *   <Callout kind="note" title="同期されないもの">…</Callout>
 * </Prose>
 * ```
 *
 * 幅を変えるときは `className`（例: `max-w-[720px]`）。`as` で article · section にもできる。
 * `data-*` の属性はそのまま要素に付く（利用マニュアルの章の `data-read-body`）。
 */
export function Prose({
  as: Tag = "div",
  className,
  children,
  ...rest
}: {
  as?: "div" | "article" | "section";
  className?: string;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <Tag className={cn("prose", className)} {...rest}>
      {children}
    </Tag>
  );
}
