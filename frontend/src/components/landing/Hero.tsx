import Link from "next/link";

import { cn } from "@d-party/ui";

import { Logo } from "@/components/Logo";
import { CHROME_WEBSTORE_URL } from "@/lib/links";

import { HeroStats } from "./HeroStats";
import { ArrowIcon, CheckIcon, DownloadIcon } from "./icons";
import type { HeroTotals } from "./loadTotals";
import { SyncMini, SyncStage } from "./SyncSign";
import styles from "./Hero.module.css";

const BADGES = [
  "完全無料",
  "広告なし",
  "Google Chrome 拡張機能",
  "Microsoft Edge 対応",
  "オープンソース",
];

const TITLE = "d-party";

/**
 * トップの最初の画面。PC は左に文 · 右に看板（3 台のプレイヤー）→ 対応サービス → 実績。
 * 1020px 以下は 文 → 対応サービス → 実績 → 看板（スマホでは文の下に小さな看板）。
 *
 * 読み込み時に順に現れる（`.enter`。CSS だけで動くので、スクリプトを待たない）。
 */
export function Hero({
  totals,
}: {
  totals: Promise<HeroTotals | null>;
}): React.JSX.Element {
  return (
    <div className={cn("wrap", styles.hero)}>
      <div className={styles.copy}>
        <div
          className={cn(styles.id, "enter")}
          style={{ animationDelay: "0.1s" }}
        >
          <span className={styles.logo}>
            <Logo width={84} height={84} />
          </span>
          {/* 1 字ずつ下から現れる。読み上げは h1 の名前（1 語）で。 */}
          <h1 className={styles.title} aria-label={TITLE}>
            {Array.from(TITLE, (ch, i) => (
              <span
                key={i}
                className={styles.ch}
                aria-hidden="true"
                style={{ animationDelay: `${0.3 + i * 0.06}s` }}
              >
                {ch}
              </span>
            ))}
          </h1>
        </div>
        <p
          className={cn(styles.lead, "enter")}
          style={{ animationDelay: "0.45s" }}
        >
          <span className="nw">dアニメストア</span>・
          <span className="nw">DMM TV</span> で、
          {/* WebKit は word-break: auto-phrase を持たず、語の途中で折るので、文節を包む。 */}
          <span className="nw">離れた友達と</span>
          <span className="nw">ウォッチパーティー。</span>
          <br />
          再生も<span className="nw">一時停止も</span>
          <span className={styles.hl}>自動でシンク</span>
          する、<span className="nw">完全無料の</span>
          <span className="nw">ブラウザ拡張機能。</span>
        </p>
        <ul className={cn("chips", styles.chips)} aria-label="特長">
          {BADGES.map((badge, i) => (
            <li
              key={badge}
              className={cn("chip", "enter", styles.chip)}
              style={{ animationDelay: `${0.6 + i * 0.06}s` }}
            >
              <CheckIcon />
              {badge}
            </li>
          ))}
        </ul>
        <div
          className={cn("btn-row", "enter", styles.btns)}
          style={{ animationDelay: "0.9s" }}
        >
          <a
            className={cn("btn", "btn-pri", styles.btn)}
            href={CHROME_WEBSTORE_URL}
            title="Chrome ウェブストア"
            target="_blank"
            rel="noreferrer noopener"
          >
            <DownloadIcon />
            今すぐインストール
          </a>
          <Link className={cn("btn", "btn-sec", styles.btn)} href="/docs">
            使い方を見る
            <ArrowIcon />
          </Link>
        </div>
        <SyncMini className="enter" style={{ animationDelay: "1s" }} />
      </div>

      <section
        className={cn(styles.svc, "enter")}
        style={{ animationDelay: "0.95s" }}
        aria-labelledby="svc-title"
      >
        <h2 id="svc-title" className={styles.svcLabel}>
          対応サービス
        </h2>
        <ul className={styles.svcList}>
          {/* サービスの色（@d-party/ui/service-colors.css）は、この帯の中だけで使う。 */}
          <li
            className={cn(
              styles.svcItem,
              "border-anime-store/50 bg-anime-store/7 hover:bg-anime-store/14",
            )}
          >
            <span
              className={cn(styles.svcDot, "bg-anime-store")}
              aria-hidden="true"
            />
            dアニメストア
          </li>
          <li
            className={cn(
              styles.svcItem,
              "border-dmm-tv/50 bg-dmm-tv/7 hover:bg-dmm-tv/14",
            )}
          >
            <span
              className={cn(styles.svcDot, "bg-dmm-tv")}
              aria-hidden="true"
            />
            DMM TV
          </li>
        </ul>
      </section>

      <section
        id="stats"
        className={cn(styles.stats, "enter")}
        style={{ animationDelay: "1.05s" }}
        aria-labelledby="stats-title"
      >
        <h2 id="stats-title" className="sr-only">
          d-party の実績
        </h2>
        <HeroStats totals={totals} />
      </section>

      <SyncStage className={styles.stage} />
    </div>
  );
}
