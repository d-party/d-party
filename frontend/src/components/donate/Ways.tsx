"use client";

import { ArrowUpRight, Clock, Gift, Heart } from "lucide-react";

import { cn } from "@d-party/ui";

import { pauseWhenOffscreen } from "@/components/motion/offscreen";

import styles from "./Donate.module.css";

/** GitHub のマーク（単色の白）。lucide-react はブランドのアイコンを持たないので、ここに持つ。 */
function GitHubMark(): React.JSX.Element {
  return (
    <svg className={styles.gh} viewBox="0 0 16 16" aria-hidden="true">
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
    </svg>
  );
}

/** カードの上半分: 暗い面に、大きなアイコンと行き先の名前。飾りなので読み上げない。 */
function Stage({
  name,
  children,
}: {
  name: string;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className={styles.stage} aria-hidden="true">
      <svg className={styles.rings} viewBox="0 0 360 360">
        <circle cx="180" cy="180" r="98" />
        <circle cx="180" cy="180" r="142" />
      </svg>
      <span className={styles.glow} />
      <span className={styles.orb}>
        <span className={styles.ico}>{children}</span>
      </span>
      <p className={styles.name}>{name}</p>
    </div>
  );
}

/**
 * 寄付の方法（2 枚の大きなカード）。カードの全体が、そのサイトへのリンク。
 *
 * - 看板の動き: 真ん中のハートからパルスが配られ、カードの大きなアイコンに届いて光る。合間に小さな
 *   ハートが 1 つずつ浮かぶ。画面外では止まる（`pauseWhenOffscreen`。無限の動き 1 つ分）。
 * - `wishlistUrl` が `null`（ほしい物リストをまだ用意していない）の間は、Amazon のカードを
 *   「準備中」として押せない形で出し、パルスも届けない。
 */
export function Ways({
  sponsorsUrl,
  wishlistUrl,
}: {
  sponsorsUrl: string;
  wishlistUrl: string | null;
}): React.JSX.Element {
  const amazon = (
    <>
      <Stage name="Amazon">
        <Gift className={styles.gift} strokeWidth={1.6} />
      </Stage>
      <div className={styles.body}>
        <h3 className={styles.title}>Amazon ほしい物リスト</h3>
        <p className={styles.text}>
          開発に使うものを、<span className="nw">ほしい物リスト</span>
          から贈れます。
        </p>
        <div className={styles.act}>
          {wishlistUrl ? (
            <>
              <span className="btn btn-sec">
                ほしい物リストを見る
                <ArrowUpRight aria-hidden="true" strokeWidth={2.2} />
              </span>
              <span className={styles.url}>
                {new URL(wishlistUrl).hostname.replace(/^www\./, "")}
              </span>
            </>
          ) : (
            <span className={styles.soonTag}>
              <Clock aria-hidden="true" strokeWidth={2} />
              準備中
            </span>
          )}
        </div>
      </div>
    </>
  );

  return (
    <div
      ref={pauseWhenOffscreen}
      className={cn(styles.grid, !wishlistUrl && styles.gridSoon)}
    >
      <ul className={styles.list}>
        <li className="enter" style={{ animationDelay: "0.5s" }}>
          <a
            className={styles.card}
            href={sponsorsUrl}
            target="_blank"
            rel="noreferrer noopener"
          >
            <Stage name="GitHub">
              <GitHubMark />
            </Stage>
            <div className={styles.body}>
              <h3 className={styles.title}>GitHub Sponsors</h3>
              <p className={styles.text}>
                GitHub アカウントで、d-party の開発を支援できます。
              </p>
              <div className={styles.act}>
                <span className="btn btn-pri">
                  GitHub Sponsors で支援する
                  <ArrowUpRight aria-hidden="true" strokeWidth={2.2} />
                </span>
                <span className={styles.url}>
                  {sponsorsUrl.replace(/^https:\/\//, "")}
                </span>
              </div>
            </div>
          </a>
        </li>
        <li
          className={cn("enter", styles.second)}
          style={{ animationDelay: "0.62s" }}
        >
          {wishlistUrl ? (
            <a
              className={cn(styles.card, styles.amazon)}
              href={wishlistUrl}
              target="_blank"
              rel="noreferrer noopener"
            >
              {amazon}
            </a>
          ) : (
            <div className={cn(styles.card, styles.amazon, styles.soon)}>
              {amazon}
            </div>
          )}
        </li>
      </ul>
      <div className={styles.deco} aria-hidden="true">
        <span className={cn(styles.wire, styles.wireL)}>
          <i />
        </span>
        <span className={cn(styles.wire, styles.wireR)}>
          <i />
        </span>
        <span className={styles.hub}>
          <span className={styles.hubC}>
            <Heart strokeWidth={1.8} />
          </span>
        </span>
        <span className={styles.hearts}>
          <Heart className={styles.heart} />
          <Heart className={cn(styles.heart, styles.heart2)} />
          <Heart className={cn(styles.heart, styles.heart3)} />
        </span>
      </div>
    </div>
  );
}
