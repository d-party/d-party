"use client";

import { Suspense, use, useMemo } from "react";
import {
  BarElement,
  CategoryScale,
  Chart as ChartJS,
  LinearScale,
  Tooltip,
  type ChartOptions,
} from "chart.js";
import { Bar as BarChartJS } from "react-chartjs-2";
import type { IconType } from "react-icons";
import {
  FaHandMiddleFinger,
  FaHeart,
  FaSadCry,
  FaSmileBeam,
  FaThumbsUp,
} from "react-icons/fa";

import type {
  HourlyAverage,
  WeekdayAverage,
} from "@/infrastructure/api/generated/model";
import type { Bar, StatsData } from "@/lib/stats";
import { Skeleton } from "@d-party/ui";

/** Keyed by the backend's `reaction_type`. Same icons as the player's buttons. */
const REACTION_META: Record<string, { Icon: IconType; label: string }> = {
  favorite: { Icon: FaHeart, label: "お気に入り" },
  thumbs_up: { Icon: FaThumbsUp, label: "いいね" },
  smile: { Icon: FaSmileBeam, label: "笑顔" },
  cry: { Icon: FaSadCry, label: "涙" },
  middle_finger: { Icon: FaHandMiddleFinger, label: "ブーイング" },
};

ChartJS.register(CategoryScale, LinearScale, BarElement, Tooltip);

/** A <canvas> cannot resolve `var(--…)`, so read the value here. */
function cssColor(name: string, fallback: string): string {
  if (typeof window === "undefined") return fallback;
  const value = getComputedStyle(document.documentElement)
    .getPropertyValue(name)
    .trim();
  return value || fallback;
}

const SKELETON_BAR_HEIGHTS = [40, 65, 30, 80, 55, 70, 45, 90, 35, 60, 50, 75];

function BarChartSkeleton(): React.JSX.Element {
  return (
    <div>
      <div className="flex h-44 items-end gap-px">
        {SKELETON_BAR_HEIGHTS.map((h, i) => (
          <Skeleton
            key={i}
            style={{ height: `${h}%` }}
            className="min-h-[2px] flex-1 rounded-t rounded-b-none"
          />
        ))}
      </div>
      <div className="mt-2 flex justify-between">
        <Skeleton className="h-3 w-16" />
        <Skeleton className="h-3 w-12" />
        <Skeleton className="h-3 w-16" />
      </div>
    </div>
  );
}

function BarChart({
  data,
  loading,
  unit,
}: {
  data: Bar[];
  loading: boolean;
  unit: string;
}): React.JSX.Element {
  const chart = useMemo(() => {
    const primary = cssColor("--primary", "oklch(0.637 0.237 25.331)");
    const card = cssColor("--card", "oklch(0.215 0.01 270)");
    const cardForeground = cssColor("--card-foreground", "oklch(0.985 0 0)");
    const barColor = `color-mix(in oklch, ${primary} 80%, transparent)`;

    const chartData = {
      labels: data.map((d) => d.label),
      datasets: [
        {
          data: data.map((d) => d.value),
          backgroundColor: barColor,
          hoverBackgroundColor: primary,
          borderRadius: 4,
          borderSkipped: "bottom" as const,
          categoryPercentage: 1,
          barPercentage: 0.9,
        },
      ],
    };

    const options: ChartOptions<"bar"> = {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      scales: {
        x: { display: false },
        y: { display: false, beginAtZero: true },
      },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: card,
          titleColor: cardForeground,
          bodyColor: cardForeground,
          borderColor: primary,
          borderWidth: 1,
          padding: 8,
          displayColors: false,
          callbacks: {
            label: (item) => `${item.formattedValue} ${unit}`,
          },
        },
      },
    };

    return { chartData, options };
  }, [data, unit]);

  if (loading) {
    return <BarChartSkeleton />;
  }
  if (data.length === 0) {
    return <p className="text-sm text-muted-foreground">データがありません。</p>;
  }
  const max = Math.max(1, ...data.map((d) => d.value));
  return (
    <div>
      <div className="h-44">
        <BarChartJS data={chart.chartData} options={chart.options} />
      </div>
      <div className="mt-2 flex justify-between text-xs text-muted-foreground">
        <span>{data[0].label}</span>
        <span>最大 {max}</span>
        <span>{data[data.length - 1].label}</span>
      </div>
    </div>
  );
}

const formatAverage = (value: number): string =>
  value.toLocaleString("ja-JP", { maximumFractionDigits: 2 });

/** 平均のグラフの 1 本。`label` は x 軸、`title` はツールチップとピークの表示に出す。 */
type AverageBar = { label: string; title: string; average: number };

/**
 * 1 日あたりの平均を並べる棒グラフ（時間帯別 · 曜日別）。いちばん多い 1 本だけ濃く塗り、
 * 見出しの横にその名前と値を出す。
 */
function AverageChart({
  heading,
  note,
  bars,
  loading,
}: {
  heading: string;
  note: string;
  bars: AverageBar[];
  loading: boolean;
}): React.JSX.Element {
  const peakIndex = bars.reduce(
    (best, bar, index) =>
      bar.average > (bars[best]?.average ?? 0) ? index : best,
    -1,
  );
  const peak: AverageBar | undefined = bars[peakIndex];

  const chart = useMemo(() => {
    const primary = cssColor("--primary", "oklch(0.637 0.237 25.331)");
    const muted = cssColor("--muted-foreground", "oklch(0.705 0.015 286.067)");
    const card = cssColor("--card", "oklch(0.215 0.01 270)");
    const cardForeground = cssColor("--card-foreground", "oklch(0.985 0 0)");
    const barColor = `color-mix(in oklch, ${primary} 55%, transparent)`;

    const chartData = {
      labels: bars.map((bar) => bar.label),
      datasets: [
        {
          data: bars.map((bar) => bar.average),
          backgroundColor: bars.map((_, index) =>
            index === peakIndex ? primary : barColor,
          ),
          hoverBackgroundColor: primary,
          borderRadius: 4,
          borderSkipped: "bottom" as const,
          categoryPercentage: 1,
          barPercentage: 0.85,
        },
      ],
    };

    const options: ChartOptions<"bar"> = {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      scales: {
        x: {
          grid: { display: false },
          border: { display: false },
          ticks: { color: muted, autoSkip: false, maxRotation: 0 },
        },
        y: { display: false, beginAtZero: true },
      },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: card,
          titleColor: cardForeground,
          bodyColor: cardForeground,
          borderColor: primary,
          borderWidth: 1,
          padding: 8,
          displayColors: false,
          callbacks: {
            title: (items) => bars[items[0].dataIndex]?.title ?? "",
            label: (item) => `平均 ${formatAverage(item.parsed.y ?? 0)} 人`,
          },
        },
      },
    };

    return { chartData, options };
  }, [bars, peakIndex]);

  return (
    <section className="rounded-2xl border border-border bg-card p-6">
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="font-semibold">{heading}</h2>
        {loading ? (
          <Skeleton className="h-4 w-40" />
        ) : peak ? (
          <p className="text-sm text-muted-foreground">
            ピーク{" "}
            <span className="font-semibold text-foreground">{peak.title}</span>
            {" · "}平均{" "}
            <span className="font-semibold text-foreground tabular-nums">
              {formatAverage(peak.average)}
            </span>{" "}
            人
          </p>
        ) : null}
      </div>
      {loading ? (
        <BarChartSkeleton />
      ) : !peak ? (
        <p className="text-sm text-muted-foreground">データがありません。</p>
      ) : (
        <div className="h-48">
          <BarChartJS data={chart.chartData} options={chart.options} />
        </div>
      )}
      <p className="mt-3 text-xs text-muted-foreground">{note}</p>
    </section>
  );
}

/** 0〜23 時の 24 本。x 軸の時刻は 3 時間おきに出す。 */
const toHourlyBars = (rows: HourlyAverage[]): AverageBar[] =>
  rows.map((row) => ({
    label: row.hour % 3 === 0 ? `${row.hour}時` : "",
    title: `${row.hour}時台`,
    average: row.average,
  }));

/** backend の `weekday`（0 が月曜、6 が日曜）の順。 */
const WEEKDAY_NAMES = ["月", "火", "水", "木", "金", "土", "日"];

/** 月〜日の 7 本。 */
const toWeekdayBars = (rows: WeekdayAverage[]): AverageBar[] =>
  rows.map((row) => {
    const name = WEEKDAY_NAMES[row.weekday] ?? `${row.weekday}`;
    return { label: name, title: `${name}曜日`, average: row.average };
  });

function StatCard({
  label,
  value,
}: {
  label: string;
  /** 読み込み中は undefined。 */
  value: number | undefined;
}): React.JSX.Element {
  return (
    <div className="rounded-2xl border border-border bg-card p-5">
      <p className="text-sm text-muted-foreground">{label}</p>
      {value === undefined ? (
        <Skeleton className="mt-2 h-9 w-20" />
      ) : (
        <p className="mt-2 text-3xl font-bold tabular-nums">
          {value.toLocaleString()}
        </p>
      )}
    </div>
  );
}

/** The backend pads a full year of mostly zeros; trim both ends so bars are visible. */
function trimZeroEdges(bars: Bar[]): Bar[] {
  const first = bars.findIndex((b) => b.value > 0);
  if (first === -1) return [];
  let last = bars.length - 1;
  while (last > first && bars[last].value === 0) last--;
  return bars.slice(first, last + 1);
}

/**
 * 統計のダッシュボード。`stats` はページ（サーバー）が取り始めた Promise で、届くまでは
 * 同じ形のスケルトンを出す（`<Suspense>`）。
 */
export function StatsDashboard({
  stats,
}: {
  stats: Promise<StatsData | null>;
}): React.JSX.Element {
  return (
    <Suspense fallback={<StatsView value={undefined} />}>
      <LoadedStats stats={stats} />
    </Suspense>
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
      <p className="rounded-xl border border-border bg-card p-6 text-center text-muted-foreground">
        統計情報を取得できませんでした。時間をおいて再度お試しください。
      </p>
    );
  }
  return <StatsView value={value} />;
}

/** `value` が無い間（読み込み中）はスケルトンを出す。 */
function StatsView({
  value,
}: {
  value: StatsData | undefined;
}): React.JSX.Element {
  const loading = value === undefined;

  const totals = value?.totals;
  const userSeries = trimZeroEdges(value?.userSeries ?? []);
  const roomSeries = trimZeroEdges(value?.roomSeries ?? []);
  const reactions = value?.reactions ?? [];
  const hourlyBars = useMemo(() => toHourlyBars(value?.hourly ?? []), [value]);
  const weekdayBars = useMemo(
    () => toWeekdayBars(value?.weekday ?? []),
    [value],
  );
  const maxReaction = Math.max(1, ...reactions.map((r) => r.count));

  return (
    <div className="space-y-10">
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
        <StatCard label="累計ユーザー" value={totals?.userAll} />
        <StatCard label="累計ルーム" value={totals?.roomAll} />
        <StatCard label="累計リアクション" value={totals?.reactionAll} />
        <StatCard label="接続中ユーザー" value={totals?.userAlive} />
        <StatCard label="接続中ルーム" value={totals?.roomAlive} />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <section className="rounded-2xl border border-border bg-card p-6">
          <h2 className="mb-4 font-semibold">1日ごとのユーザー数</h2>
          <BarChart data={userSeries} loading={loading} unit="ユーザー" />
        </section>
        <section className="rounded-2xl border border-border bg-card p-6">
          <h2 className="mb-4 font-semibold">1日ごとのルーム数</h2>
          <BarChart data={roomSeries} loading={loading} unit="ルーム" />
        </section>
      </div>

      <AverageChart
        heading="1時間ごとの平均利用者数"
        note="入室した時刻をもとに、各時間帯に入室したユーザー数の 1 日あたりの平均を表示しています。"
        bars={hourlyBars}
        loading={loading}
      />

      <AverageChart
        heading="曜日ごとの平均利用者数"
        note="入室した日をもとに、各曜日に入室したユーザー数の 1 日あたりの平均を表示しています。"
        bars={weekdayBars}
        loading={loading}
      />

      <section className="rounded-2xl border border-border bg-card p-6">
        <h2 className="mb-4 font-semibold">リアクション種別ごとの累計</h2>
        {loading ? (
          <ul className="space-y-2">
            {Array.from({ length: 5 }).map((_, i) => (
              <li key={i} className="flex items-center gap-3">
                <Skeleton className="h-5 w-6 shrink-0" />
                <Skeleton
                  className="h-3"
                  style={{ width: `${90 - i * 15}%` }}
                />
              </li>
            ))}
          </ul>
        ) : reactions.length === 0 ? (
          <p className="text-sm text-muted-foreground">データがありません。</p>
        ) : (
          <ul className="space-y-2">
            {reactions.map((r) => {
              const meta = REACTION_META[r.reaction_type];
              return (
                <li key={r.reaction_type} className="flex items-center gap-3">
                  <span
                    className="flex w-6 shrink-0 justify-center text-muted-foreground"
                    title={meta?.label ?? r.reaction_type}
                    aria-label={meta?.label ?? r.reaction_type}
                  >
                    {meta ? (
                      <meta.Icon className="h-5 w-5" aria-hidden />
                    ) : (
                      <span className="truncate text-sm">{r.reaction_type}</span>
                    )}
                  </span>
                  <span
                    className="h-3 rounded bg-primary/80"
                    style={{ width: `${(r.count / maxReaction) * 100}%` }}
                  />
                  <span className="text-sm tabular-nums">{r.count.toLocaleString()}</span>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
