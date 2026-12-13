import {
  cx,
  Star,
  LiquidStops,
  onClock,
  type LiquidArtProps,
} from "./artParts";

/**
 * ローディングの絵「シャンパンタワー」（大きい絵 · 20px の小さい絵）。共通の部品は `artParts.tsx`。
 * 上の段から順に満ちてあふれ、下の段へ流れる。1 段目の液の動き（data-lq-clock）が色の時計。
 */

const COUPE =
  "M-11 0 L11 0 C10.6 5.4 5.6 8.6 0 8.6 C-5.6 8.6 -10.6 5.4 -11 0 Z M0 8.6 L0 14.2";
const TOWER: readonly [number, number, "t1" | "t2" | "t3"][] = [
  [50, 36, "t1"],
  [38.5, 52, "t2"],
  [61.5, 52, "t2"],
  [27, 68, "t3"],
  [50, 68, "t3"],
  [73, 68, "t3"],
];

export function TowerArt({
  uid,
  color,
  onRefill,
}: LiquidArtProps): React.JSX.Element {
  return (
    <svg
      className={cx("l03", color)}
      viewBox="0 0 100 100"
      aria-hidden="true"
      onAnimationIteration={onClock(onRefill)}
    >
      <defs>
        <linearGradient id={`${uid}q`} x1="0" y1="0" x2="0" y2="1">
          <LiquidStops />
        </linearGradient>
        <linearGradient
          id={`${uid}s`}
          gradientUnits="userSpaceOnUse"
          x1="0"
          y1="8"
          x2="0"
          y2="24"
        >
          <stop className={cx("q2")} offset="0" stopOpacity="0" />
          <stop className={cx("q2")} offset="1" />
        </linearGradient>
        <radialGradient id={`${uid}r`}>
          <stop className={cx("q2")} offset="0" stopOpacity=".3" />
          <stop className={cx("q2")} offset="1" stopOpacity="0" />
        </radialGradient>
        <clipPath id={`${uid}c`}>
          <path d="M-10.4 .7 L10.4 .7 C10 5 5.3 7.8 0 7.8 C-5.3 7.8 -10 5 -10.4 .7 Z" />
        </clipPath>
      </defs>
      <ellipse
        className={cx("glow")}
        cx="50"
        cy="56"
        rx="46"
        ry="38"
        fill={`url(#${uid}r)`}
      />
      <g transform="translate(50 62) scale(1.12) translate(-50 -62)">
        <path
          className={cx("pour")}
          d="M50 6 L50 43"
          stroke={`url(#${uid}s)`}
          pathLength="100"
        />
        <g className={cx("dr")}>
          <path
            className={cx("d1")}
            d="M39.3 36.6 C38.7 40 38.5 44 38.5 57"
            pathLength="100"
          />
          <path
            className={cx("d1")}
            d="M60.7 36.6 C61.3 40 61.5 44 61.5 57"
            pathLength="100"
          />
          <path
            className={cx("d2")}
            d="M27.8 52.6 C27.2 56 27 60 27 73"
            pathLength="100"
          />
          <path className={cx("d2")} d="M50 53.2 L50 73" pathLength="100" />
          <path
            className={cx("d2")}
            d="M72.2 52.6 C72.8 56 73 60 73 73"
            pathLength="100"
          />
        </g>
        <g>
          {TOWER.map(([x, y, tier], i) => (
            <g key={`${x} ${y}`} transform={`translate(${x} ${y})`}>
              <g clipPath={`url(#${uid}c)`}>
                <g
                  className={cx("lq", tier)}
                  data-lq-clock={i === 0 ? "" : undefined}
                >
                  <rect
                    x="-12"
                    y="1.1"
                    width="24"
                    height="8"
                    fill={`url(#${uid}q)`}
                  />
                  <rect
                    className={cx("fz")}
                    x="-12"
                    y=".7"
                    width="24"
                    height="1"
                    fill="#fff"
                  />
                </g>
              </g>
            </g>
          ))}
        </g>
        <g className={cx("ol")}>
          {TOWER.map(([x, y]) => (
            <g key={`${x} ${y}`} transform={`translate(${x} ${y})`}>
              <path d={COUPE} />
              <ellipse cx="0" cy="15" rx="5" ry="1" />
              <path className={cx("hl")} d="M-8 2.2 C-7 4.6 -5 6 -2.6 6.7" />
            </g>
          ))}
        </g>
        <Star cx={63.5} cy={31} r={4.2} className={cx("tw")} />
        <Star cx={23.5} cy={47} r={3.2} className={cx("tw", "w2")} />
        <Star cx={77.5} cy={47.5} r={3.4} className={cx("tw", "w3")} />
        <Star cx={50} cy={62.6} r={2.6} className={cx("tw", "w4")} />
      </g>
    </svg>
  );
}

/** 20px: 1 段目 1 つと 2 段目 2 つ（1 色）。上が満ちてから下の 2 つが満ち、上から順に空く。 */
const SMALL_BOWL =
  "M-5.8 0 L5.8 0 C5.7 3.4 3.1 5 0 5 C-3.1 5 -5.7 3.4 -5.8 0 Z";
const SMALL_TOWER: readonly [number, number, "s1" | "s2", string][] = [
  [12, 3.2, "s1", "M0 5 L0 9.2"],
  [6, 12.8, "s2", "M0 5 L0 8.6 M-3 9.4 L3 9.4"],
  [18, 12.8, "s2", "M0 5 L0 8.6 M-3 9.4 L3 9.4"],
];

export function TowerSmall({ uid }: { uid: string }): React.JSX.Element {
  return (
    <svg
      className={cx("l03s")}
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <defs>
        <clipPath id={`${uid}sc`}>
          <path d="M-5.2 .7 L5.2 .7 C5.1 3.3 2.9 4.4 0 4.4 C-2.9 4.4 -5.1 3.3 -5.2 .7 Z" />
        </clipPath>
      </defs>
      {SMALL_TOWER.map(([x, y, tier, stem]) => (
        <g key={`${x} ${y}`} transform={`translate(${x} ${y})`}>
          <g clipPath={`url(#${uid}sc)`}>
            <rect
              className={cx(tier)}
              x="-7"
              y=".6"
              width="14"
              height="4.8"
              fill="currentColor"
              stroke="none"
            />
          </g>
          <path
            d={`${SMALL_BOWL} ${stem}`}
            fill="currentColor"
            fillOpacity=".22"
            strokeWidth="1.6"
          />
        </g>
      ))}
    </svg>
  );
}
