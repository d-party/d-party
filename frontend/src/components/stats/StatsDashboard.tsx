"use client";

import { Suspense, use, useMemo } from "react";

import { cn } from "@d-party/ui";

import type { Bar, StatsData, Totals } from "@/lib/stats";

import {
  AverageChart,
  HOURLY_AXIS,
  WEEKDAY_AXIS,
  toHourlyBars,
  toWeekdayBars,
} from "./AverageChart";
import { DailyChart, type DailyRow } from "./DailyChart";
import { countUp } from "./motion";
import { Reactions } from "./Reactions";
import styles from "./Stats.module.css";

/**
 * 統計のダッシュボード。`stats` はページ（サーバー）が取り始めた Promise で、届くまでは
 * 同じ形の枠を出す（`<Suspense>`。点滅させず、日ごとのグラフの所にローディングを 1 つ）。
 */
export function StatsDashboard({
  stats,
}: {
  stats: Promise<StatsData | null>;
}): React.JSX.Element {
  return (
    <div className={cn("wrap", styles.stats)}>
      <Suspense fallback={<StatsView value={undefined} />}>
        <LoadedStats stats={stats} />
      </Suspense>
    </div>
  );
}

function LoadedStats({
  stats,
}: {
  stats: Promise<StatsData | null>;
}): React.JSX.Element {
  const value = use(stats);
  if (value === null) {
    return (
      <p
        className={cn("enter", styles.error)}
        style={{ animationDelay: ".46s" }}
      >
        統計情報を取得できませんでした。時間をおいて再度お試しください。
      </p>
    );
  }
  return <StatsView value={value} />;
}

/**
 * ユーザーとルームを同じ日にそろえ、両端の「どちらも 0」の日を落とす（backend は 1 年分を 0 で埋めて返す）。
 */
function toDailyRows(users: Bar[], rooms: Bar[]): DailyRow[] {
  const byDay = new Map<string, DailyRow>();
  for (const { label, value } of users) {
    byDay.set(label, { day: label, user: value, room: 0 });
  }
  for (const { label, value } of rooms) {
    const row = byDay.get(label) ?? { day: label, user: 0, room: 0 };
    byDay.set(label, { ...row, room: value });
  }
  const rows = [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day));
  const used = (row: DailyRow): boolean => row.user > 0 || row.room > 0;
  const first = rows.findIndex(used);
  if (first === -1) return [];
  let last = rows.length - 1;
  while (last > first && !used(rows[last])) last--;
  return rows.slice(first, last + 1);
}

/** `value` が無い間（読み込み中）は、同じ形の枠を出す。 */
function StatsView({
  value,
}: {
  value: StatsData | undefined;
}): React.JSX.Element {
  const loading = value === undefined;
  const daily = useMemo(
    () => value && toDailyRows(value.userSeries, value.roomSeries),
    [value],
  );
  const hourly = useMemo(
    () => (value ? toHourlyBars(value.hourly) : HOURLY_AXIS),
    [value],
  );
  const weekday = useMemo(
    () => (value ? toWeekdayBars(value.weekday) : WEEKDAY_AXIS),
    [value],
  );

  return (
    <>
      <TotalsPanel totals={value?.totals} />
      <DailyChart rows={daily} />
      <AverageChart
        id="t-hour"
        heading="1時間ごとの平均利用者数"
        note="入室した時刻をもとに、各時間帯に入室したユーザー数の 1 日あたりの平均を表示しています。"
        bars={hourly}
        loading={loading}
        fill={0.64}
        radius={4}
        stagger={0.028}
      />
      <div className={styles.pair}>
        <AverageChart
          id="t-week"
          heading="曜日ごとの平均利用者数"
          note="入室した日をもとに、各曜日に入室したユーザー数の 1 日あたりの平均を表示しています。"
          bars={weekday}
          loading={loading}
          fill={0.5}
          radius={6}
          stagger={0.07}
        />
        <Reactions reactions={value?.reactions} />
      </div>
    </>
  );
}

/** 合計の 1 つ。アイコンは lucide の形（log-out · door-closed · heart · plug · door-open）を写したもの。 */
type TotalItem = { key: keyof Totals; label: string; icon: React.ReactNode };

const svg = (paths: string[]): React.ReactNode => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    {paths.map((d) => (
      <path key={d} d={d} />
    ))}
  </svg>
);

const ALL_TIME: readonly TotalItem[] = [
  {
    key: "userAll",
    label: "累計ユーザー",
    icon: svg([
      "M10 4H6.5A1.5 1.5 0 0 0 5 5.5v13A1.5 1.5 0 0 0 6.5 20H10",
      "M14 8l4 4-4 4",
      "M18 12H9",
    ]),
  },
  {
    key: "roomAll",
    label: "累計ルーム",
    icon: svg([
      "M4 21h16",
      "M6 21V4.5a1.5 1.5 0 0 1 1.5-1.5h9A1.5 1.5 0 0 1 18 4.5V21",
      "M14.5 12h.01",
    ]),
  },
  {
    key: "reactionAll",
    label: "累計リアクション",
    icon: svg([
      "M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z",
    ]),
  },
];

const NOW: readonly TotalItem[] = [
  {
    key: "userAlive",
    label: "接続中ユーザー",
    icon: svg([
      "M12 22v-5",
      "M9 8V2",
      "M15 8V2",
      "M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z",
    ]),
  },
  {
    key: "roomAlive",
    label: "接続中ルーム",
    icon: svg([
      "M13 4h3a2 2 0 0 1 2 2v14",
      "M2 20h3",
      "M13 20h9",
      "M10 12v.01",
      "M13 4.56v16.16a1 1 0 0 1-1.24.97L5 20V5.56a2 2 0 0 1 1.52-1.94l4-1A2 2 0 0 1 13 4.56Z",
    ]),
  },
];

/** 合計（左の板 = 累計 3 つ · 右の板 = 接続中 2 つ）。見えたら 0 から数え上げる。 */
function TotalsPanel({
  totals,
}: {
  /** 読み込み中は undefined。 */
  totals: Totals | undefined;
}): React.JSX.Element {
  const cell = (item: TotalItem, order: number): React.ReactNode => {
    const value = totals?.[item.key];
    return (
      <li key={item.key} className={styles.cell}>
        <p className={styles.label}>
          <span className={styles.ico}>{item.icon}</span>
          {item.label}
        </p>
        {value === undefined ? (
          <span className={cn(styles.ph, styles.phNum)} aria-hidden="true" />
        ) : (
          <p
            ref={countUp}
            className={cn("num", styles.totNum)}
            data-count={value}
            data-wait={500 + order * 80}
          >
            {value.toLocaleString("ja-JP")}
          </p>
        )}
      </li>
    );
  };

  return (
    <div className={styles.totals}>
      <ul
        className={cn("enter", styles.tot)}
        style={{ animationDelay: ".46s" }}
      >
        {ALL_TIME.map((item, i) => cell(item, i))}
      </ul>
      <ul
        className={cn("enter", styles.tot, styles.now)}
        style={{ animationDelay: ".54s" }}
      >
        {NOW.map((item, i) => cell(item, ALL_TIME.length + i))}
      </ul>
    </div>
  );
}
