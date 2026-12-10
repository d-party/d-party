"use client";

import { Suspense, use, useCallback } from "react";

import { INSTALL_COUNT } from "@/lib/site";
import { Skeleton } from "@d-party/ui";

import { DownloadIcon, HeartIcon } from "./icons";
import type { HeroTotals } from "./loadTotals";
import styles from "./HeroStats.module.css";

/**
 * トップの実績のパネル。白い数字を同じ大きさで並べ、小さな印とラベル（見出しと注記は置かない）。
 *
 * - ルーム作成 · 入室 · リアクションは統計 API（直近 365 日）。ページがサーバーで取り始めた Promise を
 *   `use()` で読み、届くまではスケルトン。取れなければ数を「—」にする（インストール数は出す）。
 * - インストール数は `lib/site.ts` の固定値。
 * - 画面に入ると 0 から数え上がる（動きを減らす設定では最初から最終の値）。
 */
export function HeroStats({
  totals,
}: {
  totals: Promise<HeroTotals | null>;
}): React.JSX.Element {
  return (
    <Suspense fallback={<Meters totals={undefined} />}>
      <LoadedMeters totals={totals} />
    </Suspense>
  );
}

function LoadedMeters({
  totals,
}: {
  totals: Promise<HeroTotals | null>;
}): React.JSX.Element {
  return <Meters totals={use(totals)} />;
}

const format = new Intl.NumberFormat("ja-JP").format;

function RoomIcon(): React.JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 21h16" />
      <path d="M6 21V4.5a1.5 1.5 0 0 1 1.5-1.5h9A1.5 1.5 0 0 1 18 4.5V21" />
      <path d="M14.5 12h.01" />
    </svg>
  );
}

function EnterIcon(): React.JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M10 4H6.5A1.5 1.5 0 0 0 5 5.5v13A1.5 1.5 0 0 0 6.5 20H10" />
      <path d="M14 8l4 4-4 4" />
      <path d="M18 12H9" />
    </svg>
  );
}

/** `totals` が `undefined` の間は読み込み中（スケルトン）、`null` は取れなかった。 */
function Meters({
  totals,
}: {
  totals: HeroTotals | null | undefined;
}): React.JSX.Element {
  const meters: {
    label: string;
    icon: React.ReactNode;
    value: number | null | undefined;
  }[] = [
    {
      label: "ルーム作成",
      icon: <RoomIcon />,
      value: totals && totals.rooms,
    },
    {
      label: "人が入室",
      icon: <EnterIcon />,
      value: totals && totals.entries,
    },
    {
      label: "人がインストール",
      icon: <DownloadIcon />,
      value: INSTALL_COUNT,
    },
    {
      label: "リアクション",
      icon: <HeartIcon />,
      value: totals && totals.reactions,
    },
  ];
  return (
    <ul className={styles.meters} aria-busy={totals === undefined}>
      {meters.map(({ label, icon, value }, i) => (
        <li key={label} className={styles.meter}>
          {value === undefined ? (
            <Skeleton className={styles.skel} />
          ) : value === null ? (
            <span className={`${styles.num} num`}>—</span>
          ) : (
            <CountUp value={value} wait={500 + i * 100} />
          )}
          <p className={styles.cap}>
            <span className={styles.ico} aria-hidden="true">
              {icon}
            </span>
            {label}
          </p>
        </li>
      ))}
    </ul>
  );
}

/** 数え上げの長さ（ミリ秒）。終わりにゆっくりになる（easeOutQuart）。 */
const COUNT_MS = 1700;

/**
 * 画面に入ってから `wait` ミリ秒後に、0 から `value` まで数え上がる数字。
 * マークアップ（サーバーの HTML）は最初から最終の値なので、スクリプトが動かなくても正しい数が見える。
 * 数えている途中の値は読み上げない（読み上げは最終の値の 1 つだけ）。
 */
function CountUp({
  value,
  wait,
}: {
  value: number;
  wait: number;
}): React.JSX.Element {
  const attach = useCallback(
    (el: HTMLSpanElement | null) => {
      if (!el) return;
      // React が持つテキストノードを書き換える（ノードを差し替えない）。
      const text = el.firstChild;
      if (!(text instanceof Text)) return;
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        return;
      }
      let frame = 0;
      const final = format(value);
      const observer = new IntersectionObserver(
        (entries) => {
          if (!entries.some((entry) => entry.isIntersecting)) return;
          observer.disconnect();
          const start = performance.now() + wait;
          text.data = "0";
          const step = (now: number): void => {
            const k = Math.min(1, Math.max(0, (now - start) / COUNT_MS));
            text.data = format(Math.round(value * (1 - Math.pow(1 - k, 4))));
            if (k < 1) frame = requestAnimationFrame(step);
          };
          frame = requestAnimationFrame(step);
        },
        { rootMargin: "0px 0px -10% 0px" },
      );
      observer.observe(el);
      return () => {
        observer.disconnect();
        cancelAnimationFrame(frame);
        text.data = final;
      };
    },
    [value, wait],
  );
  return (
    <>
      <span ref={attach} className={`${styles.num} num`} aria-hidden="true">
        {format(value)}
      </span>
      <span className="sr-only">{format(value)}</span>
    </>
  );
}
