"use client";

import { cn } from "@d-party/ui";

import { countUp } from "@/components/motion/countUp";
import { EnterIcon, LineIcon, RoomIcon } from "@/components/ui/icons";
import { formatCount } from "@/lib/format";
import type { Totals } from "@/lib/stats";

import styles from "./Stats.module.css";

/** 合計の 1 つ。アイコンは見本の形（入室 · ルームは `ui/icons`、ほかは lucide の heart · plug · door-open を写したもの）。 */
type TotalItem = { key: keyof Totals; label: string; icon: React.ReactNode };

const svg = (paths: string[]): React.ReactNode => (
  <LineIcon strokeWidth={2}>
    {paths.map((d) => (
      <path key={d} d={d} />
    ))}
  </LineIcon>
);

const ALL_TIME: readonly TotalItem[] = [
  {
    key: "userAll",
    label: "累計ユーザー",
    icon: <EnterIcon strokeWidth={2} />,
  },
  {
    key: "roomAll",
    label: "累計ルーム",
    icon: <RoomIcon strokeWidth={2} />,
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
export function TotalsPanel({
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
            {formatCount(value)}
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
