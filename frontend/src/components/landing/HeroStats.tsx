"use client";

import { Suspense, use } from "react";

import { Skeleton } from "@d-party/ui";

import { countUp } from "@/components/motion/countUp";
import {
  DownloadIcon,
  EnterIcon,
  HeartIcon,
  RoomIcon,
} from "@/components/ui/icons";
import type { HeroTotals } from "@/infrastructure/stats";
import { formatCount } from "@/lib/format";
import { INSTALL_COUNT } from "@/lib/site";

import styles from "./HeroStats.module.css";

/**
 * トップの実績のパネル。白い数字を同じ大きさで並べ、小さな印とラベル（見出しと注記は置かない）。
 *
 * - ルーム作成 · 入室 · リアクションは統計 API（直近 365 日）。ページがサーバーで取り始めた Promise を
 *   `use()` で読み、届くまではスケルトン。取れなければ数を「—」にする（インストール数は出す）。
 * - インストール数は `lib/site.ts` の固定値。
 * - 画面に入ると 0 から数え上がる（動きを減らす設定 · すでに見えているときは最初から最終の値）。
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

/**
 * 画面に入ってから `wait` ミリ秒後に、0 から `value` まで数え上がる数字（`components/motion/countUp.ts`）。
 * 数えている途中の値は読み上げない（読み上げは最終の値の 1 つだけ）。
 */
function CountUp({
  value,
  wait,
}: {
  value: number;
  wait: number;
}): React.JSX.Element {
  return (
    <>
      <span
        ref={countUp}
        className={`${styles.num} num`}
        data-count={value}
        data-wait={wait}
        aria-hidden="true"
      >
        {formatCount(value)}
      </span>
      <span className="sr-only">{formatCount(value)}</span>
    </>
  );
}
