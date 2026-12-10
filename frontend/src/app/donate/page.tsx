import type { Metadata } from "next";
import {
  ArrowRight,
  ArrowUpRight,
  MessageSquareWarning,
  Share2,
  SquarePen,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";

import { cn } from "@d-party/ui";

import styles from "@/components/donate/Donate.module.css";
import { Ways } from "@/components/donate/Ways";
import { Reveal } from "@/components/motion/Reveal";
import { BgGlow } from "@/components/ui/BgGlow";
import { PageHead } from "@/components/ui/PageHead";
import {
  AMAZON_WISHLIST_URL,
  CHROME_WEBSTORE_URL,
  GITHUB_ISSUES_URL,
  GITHUB_SPONSORS_URL,
} from "@/lib/links";
import { pageMetadata } from "@/lib/metadata";

export const metadata: Metadata = pageMetadata({
  path: "/donate",
  title: "寄付",
  description:
    "d-party を応援する方法。d-party は、個人の有志が開発・運営している無料のオープンソースプロジェクトです。いただいた寄付は、サーバーの維持と開発を続けるために使わせていただきます。",
});

/**
 * 見出しの中の、まとまりで折り返したい語句。文節で折り返せないブラウザ（Safari · Firefox）でも、
 * 語の途中で切れない（幅が足りなければ、中で折り返す）。
 */
function Chunk({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <span className="inline-block">{children}</span>;
}

/** お金をかけない応援。`href` が `/` で始まるものはサイトの中、それ以外は外のサイト（新しいタブ）。 */
const FREE_WAYS: {
  title: React.ReactNode;
  href: string;
  color: string;
  Icon: LucideIcon;
}[] = [
  {
    title: (
      <>
        <Chunk>Chrome ウェブストアで</Chunk>
        <Chunk>レビューを書く</Chunk>
      </>
    ),
    href: CHROME_WEBSTORE_URL,
    color: "c-missile",
    Icon: SquarePen,
  },
  {
    title: (
      <>
        <Chunk>友達に</Chunk> <Chunk>d-party を紹介する</Chunk>
      </>
    ),
    href: "/",
    color: "c-party",
    Icon: Share2,
  },
  {
    title: (
      <>
        <Chunk>GitHub で不具合や</Chunk>
        <Chunk>要望を伝える</Chunk>
      </>
    ),
    href: GITHUB_ISSUES_URL,
    color: "c-mono",
    Icon: MessageSquareWarning,
  },
];

export default function DonatePage(): React.JSX.Element {
  return (
    <>
      <BgGlow />
      <PageHead
        kicker="寄付"
        title="d-party を応援する"
        lead="d-party は、個人の有志が開発・運営している無料のオープンソースプロジェクトです。広告も有料プランもありません。いただいた寄付は、サーバーの維持と開発を続けるために使わせていただきます。"
      />

      <section
        id="ways"
        className={cn("wrap", styles.sec)}
        aria-labelledby="ways-title"
      >
        <h2
          id="ways-title"
          className={cn(styles.grpTitle, "enter")}
          style={{ animationDelay: "0.4s" }}
        >
          寄付の方法
        </h2>
        <Ways
          sponsorsUrl={GITHUB_SPONSORS_URL}
          wishlistUrl={AMAZON_WISHLIST_URL}
        />
      </section>

      <section
        id="free"
        className={cn("wrap", styles.sec2)}
        aria-labelledby="free-title"
      >
        <Reveal>
          <h2 id="free-title" className={styles.grpTitle}>
            お金をかけない応援
          </h2>
        </Reveal>
        <ul className={styles.miniGrid}>
          {FREE_WAYS.map(({ title, href, color, Icon }, i) => {
            const internal = href.startsWith("/");
            const body = (
              <>
                <span className="card-ico">
                  <Icon aria-hidden="true" strokeWidth={1.9} />
                </span>
                <div className={styles.miniT}>
                  <h3 className="card-title">{title}</h3>
                </div>
                <span
                  className={cn(styles.miniGo, !internal && styles.ext)}
                  aria-hidden="true"
                >
                  {internal ? (
                    <ArrowRight strokeWidth={2.2} />
                  ) : (
                    <ArrowUpRight strokeWidth={2.2} />
                  )}
                </span>
              </>
            );
            const className = cn("card", color, styles.mini);
            return (
              <Reveal as="li" key={href} delay={i * 0.08}>
                {internal ? (
                  <Link className={className} href={href}>
                    {body}
                  </Link>
                ) : (
                  <a
                    className={className}
                    href={href}
                    target="_blank"
                    rel="noreferrer noopener"
                  >
                    {body}
                  </a>
                )}
              </Reveal>
            );
          })}
        </ul>
      </section>
    </>
  );
}
