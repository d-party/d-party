"use client";

import { Suspense, use, useMemo } from "react";

import { cn } from "@d-party/ui";

import type { Bar, StatsData } from "@/infrastructure/stats";

import {
  AverageChart,
  HOURLY_AXIS,
  WEEKDAY_AXIS,
  toHourlyBars,
  toWeekdayBars,
} from "./AverageChart";
import { DailyChart, type DailyRow } from "./DailyChart";
import { Effects } from "./Effects";
import { Reactions } from "./Reactions";
import styles from "./Stats.module.css";
import { TotalsPanel } from "./TotalsPanel";

/**
 * 統計のダッシュボード。`stats` はページ（サーバー）が取り始めた Promise で、届くまでは
 * 同じ形の枠を出す（`<Suspense>`。点滅させず、日ごとのグラフの所にローディングを 1 つ）。
 * 段の登場の動きは、この入れ物（Suspense の外）の時計に合わせる（`Stats.module.css` の `.rise`）ので、
 * 枠と中身が差し替わっても頭からやり直さない。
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
      <p className={cn(styles.error, styles.rise, styles.rise1)}>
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
      {/* 種別ごとの累計（同じ形のカード）を並べる。 */}
      <div className={styles.pair}>
        <Reactions reactions={value?.reactions} />
        <Effects effects={value?.effects} />
      </div>
    </>
  );
}
