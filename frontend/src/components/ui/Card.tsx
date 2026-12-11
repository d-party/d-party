import { ArrowRight } from "lucide-react";
import Link from "next/link";

import { cn } from "@d-party/ui";

/**
 * カード（アイコン · 番号 · 題 · 文）。上の縁の細い線と、アイコンの枠の色は `color` で決める。
 * `href` を渡すと押せるカード（hover で浮き、「読む →」の矢印が進む）。class は `globals.css` の `.card`。
 *
 * ```tsx
 * <ul className="grid-3">   // 3 枚まで横に並べる（.grid-2 も。1020px 以下で 2 列 · 640px 以下で 1 列）
 *   <Reveal as="li">
 *     <Card color="red" icon={<RefreshCw />} no="01" title="再生を自動シンク">
 *       ルーム参加者の再生・一時停止・シークを自動で同期。
 *     </Card>
 *   </Reveal>
 *   <Reveal as="li" delay={0.08}>
 *     <Card color="missile" icon={<BookOpen />} no="03" title="はじめる準備" href="/docs/getting-started">
 *       対応ブラウザ、…
 *     </Card>
 *   </Reveal>
 * </ul>
 * ```
 *
 * - 色は意味で選ぶ: `red`（ブランド）· `missile` · `party` · `cracker` · `fw`（差し色）· `mono`（灰）。
 * - 文（children）は `<p class="card-text">` に入る。段落を分けるなど形を変えたいときは `text={false}` にして
 *   自分で書く。
 * - 外のサイトへは `external`（新しいタブで開く）。押せる文言は `go`（既定「読む」）。
 */
export type CardColor = "red" | "missile" | "party" | "cracker" | "fw" | "mono";

type CardProps = {
  title: React.ReactNode;
  color?: CardColor;
  /** lucide-react のアイコンかインラインの SVG（`aria-hidden` を付ける）。 */
  icon?: React.ReactNode;
  /** 右上の等幅の番号（「01」）。 */
  no?: string;
  titleAs?: "h2" | "h3";
  href?: string;
  external?: boolean;
  go?: React.ReactNode;
  /** children を `<p class="card-text">` で包む。 */
  text?: boolean;
  className?: string;
  children?: React.ReactNode;
};

export function Card({
  title,
  color = "mono",
  icon,
  no,
  titleAs: Title = "h3",
  href,
  external = false,
  go = "読む",
  text = true,
  className,
  children,
}: CardProps): React.JSX.Element {
  const body = (
    <>
      {(icon || no) && (
        <div className="card-top">
          {icon ? <span className="card-ico">{icon}</span> : <span />}
          {no && <span className="card-no">{no}</span>}
        </div>
      )}
      <Title className="card-title">{title}</Title>
      {children && (text ? <p className="card-text">{children}</p> : children)}
      {href && (
        <span className="card-go">
          {go}
          <ArrowRight aria-hidden="true" strokeWidth={2.2} />
        </span>
      )}
    </>
  );
  const cls = cn("card", `c-${color}`, className);
  if (!href) return <div className={cls}>{body}</div>;
  return external ? (
    <a className={cls} href={href} target="_blank" rel="noreferrer noopener">
      {body}
    </a>
  ) : (
    <Link className={cls} href={href}>
      {body}
    </Link>
  );
}
