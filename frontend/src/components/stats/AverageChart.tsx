"use client";

import { useState } from "react";

import { cn } from "@d-party/ui";

import { Reveal } from "@/components/motion/Reveal";
import type {
  HourlyAverage,
  WeekdayAverage,
} from "@/infrastructure/api/generated/model";

import { runOnView } from "./motion";
import styles from "./Stats.module.css";

/** 平均のグラフの 1 本。`label` は x 軸、`title` はなぞったときとピークの表示に出す。 */
export type AverageBar = { label: string; title: string; average: number };

const formatAverage = (value: number): string =>
  value.toLocaleString("ja-JP", { maximumFractionDigits: 2 });

/** 0〜23 時の 24 本。x 軸の時刻は 3 時間おきに出す。 */
export const toHourlyBars = (rows: HourlyAverage[]): AverageBar[] =>
  rows.map((row) => ({
    label: row.hour % 3 === 0 ? `${row.hour}時` : "",
    title: `${row.hour}時台`,
    average: row.average,
  }));

/** backend の `weekday`（0 が月曜、6 が日曜）の順。 */
const WEEKDAY_NAMES = ["月", "火", "水", "木", "金", "土", "日"];

/** 月〜日の 7 本。 */
export const toWeekdayBars = (rows: WeekdayAverage[]): AverageBar[] =>
  rows.map((row) => {
    const name = WEEKDAY_NAMES[row.weekday] ?? `${row.weekday}`;
    return { label: name, title: `${name}曜日`, average: row.average };
  });

/** 読み込み中の x 軸（値は使わない）。 */
export const HOURLY_AXIS = toHourlyBars(
  Array.from({ length: 24 }, (_, hour) => ({ hour, average: 0 })),
);
export const WEEKDAY_AXIS = toWeekdayBars(
  Array.from({ length: 7 }, (_, weekday) => ({ weekday, average: 0 })),
);

/** なぞっている棒と、値の札の位置（棒の枠の左上から）。 */
type Hot = { i: number; left: number; top: number; flip: boolean };

/**
 * 1 日あたりの平均を並べる棒グラフ（時間帯別 · 曜日別）。見えたら左から順に伸び、いちばん多い
 * 1 本だけ濃く塗って白い点を付ける。見出しの横にその名前と値を出す。なぞるとその棒の値が出る。
 * `loading` の間は、同じ枠と x 軸だけを出す。
 */
export function AverageChart({
  id,
  heading,
  note,
  bars,
  loading,
  /** 1 本の幅（枠の中の割合）と角の丸み。 */
  fill,
  radius,
  /** 1 本ずつ伸び始めを遅らせる秒数。 */
  stagger,
  delay = 0,
}: {
  id: string;
  heading: string;
  note: string;
  bars: AverageBar[];
  loading: boolean;
  fill: number;
  radius: number;
  stagger: number;
  delay?: number;
}): React.JSX.Element {
  const [hot, setHot] = useState<Hot | null>(null);
  const n = bars.length;
  const peakIndex = bars.reduce(
    (best, bar, index) =>
      bar.average > (bars[best]?.average ?? 0) ? index : best,
    -1,
  );
  const peak: AverageBar | undefined = bars[peakIndex];
  const max = peak?.average ?? 1;
  const slot = n > 0 ? 100 / n : 0;

  const move = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (!peak) return;
    const plot = event.currentTarget;
    const box = plot.getBoundingClientRect();
    const x = event.clientX - box.left;
    if ((x < 0 || x > box.width) && event.pointerType !== "touch") {
      setHot(null);
      return;
    }
    const i = Math.min(n - 1, Math.max(0, Math.floor((x / box.width) * n)));
    const readout = plot.querySelector<HTMLElement>(`.${styles.readout}`);
    const slotPx = box.width / n;
    const right = i < n / 2;
    const top = (1 - bars[i].average / max) * box.height;
    const height = readout?.offsetHeight ?? 60;
    setHot({
      i,
      top: Math.max(0, Math.min(top, box.height - height)),
      left: (i + 0.5) * slotPx + (right ? 1 : -1) * (slotPx * 0.5 + 4),
      flip: !right,
    });
  };

  const card = (
    <section
      ref={loading ? undefined : runOnView}
      className={cn("card c-red", styles.chart)}
      aria-labelledby={id}
    >
      <div className={styles.avgHead}>
        <h2 id={id} className={styles.chartTitle}>
          {heading}
        </h2>
        {peak && (
          <p className={styles.peak}>
            ピーク <strong>{peak.title}</strong> · 平均{" "}
            <strong className="num">{formatAverage(peak.average)}</strong> 人
          </p>
        )}
      </div>
      {!loading && !peak ? (
        <p className={styles.empty}>データがありません。</p>
      ) : (
        <>
          <div
            className={styles.avgBars}
            data-scrub={hot ? "" : undefined}
            onPointerMove={move}
            onPointerDown={move}
            onPointerLeave={() => setHot(null)}
            onPointerCancel={() => setHot(null)}
            aria-hidden="true"
          >
            {peak && (
              <>
                <svg className={styles.avgSvg}>
                  {bars.map((bar, i) => {
                    const h = (bar.average / max) * 100;
                    return (
                      <rect
                        key={bar.title}
                        className={cn(
                          i === peakIndex && styles.isPeak,
                          hot?.i === i && styles.isHot,
                        )}
                        x={`${i * slot + (slot * (1 - fill)) / 2}%`}
                        y={`${100 - h}%`}
                        width={`${slot * fill}%`}
                        height={`${h}%`}
                        rx={radius}
                        style={{
                          transitionDelay: `${(0.05 + i * stagger).toFixed(3)}s, 0s`,
                        }}
                      />
                    );
                  })}
                </svg>
                <span
                  className={styles.peakDot}
                  style={{ left: `${(peakIndex + 0.5) * slot}%` }}
                />
                <div
                  className={cn(styles.readout, hot?.flip && styles.flip)}
                  style={hot ? { left: hot.left, top: hot.top } : undefined}
                >
                  <span className={styles.roT}>
                    {bars[hot?.i ?? peakIndex].title}
                  </span>
                  <span className={styles.roV}>
                    <span>
                      平均{" "}
                      <span className="num">
                        {formatAverage(bars[hot?.i ?? peakIndex].average)}
                      </span>{" "}
                      人
                    </span>
                  </span>
                </div>
              </>
            )}
          </div>
          <div
            className={styles.avgX}
            style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` }}
            aria-hidden="true"
          >
            {bars.map((bar) => (
              <span key={bar.title}>{bar.label}</span>
            ))}
          </div>
          {peak && (
            <ul className="sr-only">
              {bars.map((bar) => (
                <li key={bar.title}>
                  {bar.title} 平均 {formatAverage(bar.average)} 人
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      <p className={styles.chartNote}>{note}</p>
    </section>
  );
  // 読み込み中の枠は、サーバーが送ったまま hydrate されないことがある（Suspense の fallback）。
  // スクリプトを待って現れる Reveal に入れると見えないままになるので、そのまま出す。
  return loading ? <div>{card}</div> : <Reveal delay={delay}>{card}</Reveal>;
}
