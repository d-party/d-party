"use client";

import { useMemo, useState } from "react";

import { cn } from "@d-party/ui";

import { Loader } from "@/components/loader/Loader";
import { formatCount } from "@/lib/format";

import { runOnView } from "./runOnView";
import styles from "./Stats.module.css";

/** 1 日分（ユーザーとルームを同じ日にそろえたもの）。`day` は `YYYY-MM-DD`。 */
export type DailyRow = { day: string; user: number; room: number };

type Lane = {
  key: "user" | "room";
  id: string;
  title: string;
  /** 値の単位（なぞったときの表示）。 */
  unit: string;
};

const LANES: readonly Lane[] = [
  { key: "user", id: "t-user", title: "1日ごとのユーザー数", unit: "ユーザー" },
  { key: "room", id: "t-room", title: "1日ごとのルーム数", unit: "ルーム" },
];

/** なぞっている日と、値の札の位置（カードの左上から）。 */
type Scrub = { i: number; left: number; top: number };

/** 1 日 = 幅 10（棒 8 · すき間 2）、高さ 1000 が最大。`preserveAspectRatio="none"` で枠に伸ばす。 */
function barsPath(values: number[], max: number): string {
  let d = "M1 1000";
  for (const value of values) {
    const h = Math.round((value / max) * 1000);
    d += `v-${h}h8v${h}h2`;
  }
  return `${d}z`;
}

/**
 * 日ごとのグラフ（ユーザー · ルームの 2 本のレーンが同じ時間軸）。読み込み時に再生ヘッドが
 * 左から右へ早送りし、なぞるとヘッドがその日へ動いて、2 本の値がそろって出る。
 * `rows` が無い間（読み込み中）は、同じ枠にローディングを出す。
 */
export function DailyChart({
  rows,
}: {
  rows: DailyRow[] | undefined;
}): React.JSX.Element {
  const [scrub, setScrub] = useState<Scrub | null>(null);
  const n = rows?.length ?? 0;

  const lanes = useMemo(
    () =>
      LANES.map((lane) => {
        const values = (rows ?? []).map((row) => row[lane.key]);
        const max = Math.max(0, ...values);
        return {
          ...lane,
          values,
          max,
          path: barsPath(values, Math.max(1, max)),
        };
      }),
    [rows],
  );

  const loading = rows === undefined;
  const empty = !loading && n === 0;

  const first = rows?.[0]?.day ?? "";
  const last = rows?.[n - 1]?.day ?? "";

  const move = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (loading) return;
    const card = event.currentTarget;
    const plot = card.querySelector<HTMLElement>(`.${styles.lanePlot}`);
    if (!plot) return;
    const box = plot.getBoundingClientRect();
    const x = event.clientX - box.left;
    if ((x < 0 || x > box.width) && event.pointerType !== "touch") {
      setScrub(null);
      return;
    }
    const i = Math.min(n - 1, Math.max(0, Math.floor((x / box.width) * n)));
    const cardBox = card.getBoundingClientRect();
    const left = box.left - cardBox.left + ((i + 0.5) * box.width) / n;
    const top = box.top - cardBox.top;
    setScrub((current) =>
      current?.i === i && current.left === left && current.top === top
        ? current
        : { i, left, top },
    );
  };

  const k = scrub ? (scrub.i + 1) / n : null;
  const w = n > 0 ? 100 / n : 0;

  return (
    <div
      ref={loading ? undefined : runOnView}
      className={cn(
        "card c-red",
        styles.chart,
        styles.daily,
        styles.rise,
        styles.rise3,
      )}
      data-scrub={scrub ? "" : undefined}
      onPointerMove={move}
      onPointerDown={move}
      onPointerLeave={() => setScrub(null)}
      onPointerCancel={() => setScrub(null)}
    >
      {lanes.map((lane) => (
        <section
          key={lane.key}
          className={styles.lane}
          aria-labelledby={lane.id}
        >
          <div className={styles.laneHead}>
            <h2 id={lane.id} className={styles.chartTitle}>
              {lane.title}
            </h2>
            {loading ? (
              <span
                className={cn(styles.ph, styles.phMax)}
                aria-hidden="true"
              />
            ) : empty ? null : (
              <p className={styles.laneMax}>
                最大 <span className="num">{formatCount(lane.max)}</span>
              </p>
            )}
          </div>
          {empty ? (
            <p className={styles.empty}>データがありません。</p>
          ) : (
            <div
              className={styles.lanePlot}
              role={loading ? undefined : "img"}
              aria-label={
                loading
                  ? undefined
                  : `${first} から ${last} までの${lane.title}の棒グラフ。最大 ${formatCount(lane.max)}`
              }
            >
              {!loading && (
                <svg
                  className={styles.laneSvg}
                  viewBox={`0 0 ${n * 10} 1000`}
                  preserveAspectRatio="none"
                  aria-hidden="true"
                >
                  <path d={lane.path} />
                </svg>
              )}
              {scrub && (
                <>
                  <span
                    className={styles.laneCol}
                    style={{ left: `${scrub.i * w}%`, width: `${w}%` }}
                    aria-hidden="true"
                  />
                  <span
                    className={styles.laneBar}
                    style={{
                      left: `${scrub.i * w}%`,
                      width: `${w}%`,
                      height: `${(lane.values[scrub.i] / Math.max(1, lane.max)) * 100}%`,
                    }}
                    aria-hidden="true"
                  />
                </>
              )}
              {!loading && (
                <span className={styles.laneSweep} aria-hidden="true" />
              )}
            </div>
          )}
        </section>
      ))}

      {!empty && (
        <div className={styles.railRow} aria-hidden="true">
          <div className={styles.railBox}>
            <div className={styles.rail}>
              <i
                className={styles.railFill}
                style={k === null ? undefined : { transform: `scaleX(${k})` }}
              />
              <span
                className={styles.railHead}
                style={
                  k === null
                    ? undefined
                    : { transform: `translateX(${(k - 1) * 100}%)` }
                }
              >
                <i className={styles.railDot} />
              </span>
            </div>
            <p className={styles.railDates}>
              <span>{first}</span>
              <span>{last}</span>
            </p>
          </div>
        </div>
      )}

      {scrub && rows && (
        <div
          className={cn(styles.readout, scrub.i > n * 0.6 && styles.flip)}
          style={{ left: scrub.left, top: scrub.top }}
          aria-hidden="true"
        >
          <span className={cn("num", styles.roT, styles.roDate)}>
            {rows[scrub.i].day}
          </span>
          {lanes.map((lane) => (
            <span key={lane.key} className={styles.roV}>
              <span className={styles.roKey} />
              <span>
                <span className="num">{formatCount(lane.values[scrub.i])}</span>{" "}
                {lane.unit}
              </span>
            </span>
          ))}
        </div>
      )}

      {loading && (
        <div className={styles.phLoader}>
          <Loader size="md" />
        </div>
      )}
    </div>
  );
}
