import { cn } from "@d-party/ui";

/**
 * ページの頭（下位ページの最初）: 小見出し · h1 · リード文 · 再生バーの罫。読み込み時に順に下から現れる
 * （`.enter`。CSS だけで動く）。class は `globals.css` の `.page-head` · `.kicker` · `.page-title` ·
 * `.page-lead` · `.page-rule`。
 *
 * ```tsx
 * <PageHead kicker="統計" title="d-party の統計" lead="…" />
 * <PageHead kicker="Q&A" title="よくある質問" lead={…} rule={false} />   // Q&A は罫を付けない
 * ```
 *
 * - h1 はページに 1 つ。これがそれになる。
 * - `children` はリード文と罫の間に入る（チップの列など）。
 * - 2 段組みの片側など、外側が幅と左右の余白を持つときは `wrap={false}`。
 */
export function PageHead({
  kicker,
  title,
  lead,
  rule = true,
  wrap = true,
  className,
  children,
}: {
  kicker: React.ReactNode;
  title: React.ReactNode;
  lead?: React.ReactNode;
  /** 再生バーの罫（左に赤い区間と白い玉）。Q&A では付けない。 */
  rule?: boolean;
  /** `.wrap`（最大 1200px · 左右の余白）で包む。 */
  wrap?: boolean;
  className?: string;
  children?: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className={cn(wrap && "wrap", "page-head", className)}>
      <p className="kicker enter" style={{ animationDelay: "0.1s" }}>
        {kicker}
      </p>
      <h1 className="page-title enter" style={{ animationDelay: "0.18s" }}>
        {title}
      </h1>
      {lead && (
        <p className="page-lead enter" style={{ animationDelay: "0.28s" }}>
          {lead}
        </p>
      )}
      {children}
      {rule && <PageRule />}
    </div>
  );
}

/**
 * ページの頭の終わりの罫（再生バー: 左に赤い区間と白い玉。読み込み時に左から入る）。`PageHead` が付ける。
 * 頭の形が違うページ（利用マニュアルの目次 · 章、プライバシーポリシー）は、自分の頭の終わりにこれを置く。
 */
export function PageRule(): React.JSX.Element {
  return (
    <div
      className="page-rule enter-fade"
      aria-hidden="true"
      style={{ animationDelay: "0.4s" }}
    >
      <i />
    </div>
  );
}
