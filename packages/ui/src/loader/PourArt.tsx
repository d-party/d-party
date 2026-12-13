import {
  cx,
  Star,
  LiquidStops,
  onClock,
  type LiquidArtProps,
} from "./artParts";

/**
 * ローディングの絵「注ぐ」（大きい絵 · 20px の小さい絵）。共通の部品は `artParts.tsx`。
 * 銀のシェーカーから注がれて満ち、きらめいて空に戻る。液面の動き（data-lq-clock）が色の時計。
 */

export function PourArt({
  uid,
  color,
  onRefill,
}: LiquidArtProps): React.JSX.Element {
  return (
    <svg
      className={cx("l02", color)}
      viewBox="0 0 100 100"
      aria-hidden="true"
      onAnimationIteration={onClock(onRefill)}
    >
      <defs>
        <linearGradient id={`${uid}q`} x1="0" y1="0" x2="0" y2="1">
          <LiquidStops />
        </linearGradient>
        <linearGradient id={`${uid}m`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#5a616b" />
          <stop offset=".3" stopColor="#eef1f5" />
          <stop offset=".55" stopColor="#a7aeb8" />
          <stop offset="1" stopColor="#535962" />
        </linearGradient>
        <clipPath id={`${uid}c`}>
          <path d="M53.8 36.6 L70.2 36.6 C70.2 54 68.8 63.4 62 70 C55.2 63.4 53.8 54 53.8 36.6 Z" />
        </clipPath>
      </defs>
      <g transform="translate(0 5)">
        <path
          className={cx("strm")}
          d="M44.6 24.8 C49 27.5 55 29 58 37 L60 69"
          pathLength="100"
        />
        <g clipPath={`url(#${uid}c)`}>
          <g className={cx("lqr")} data-lq-clock="">
            <rect x="50" y="39" width="24" height="34" fill={`url(#${uid}q)`} />
            <rect
              className={cx("fz")}
              x="50"
              y="37.6"
              width="24"
              height="2"
              rx="1"
              fill="#fff"
            />
          </g>
          <circle className={cx("bb", "b1")} cx="59.5" cy="66" r="1" />
          <circle className={cx("bb", "b2")} cx="63.5" cy="64.5" r=".8" />
          <circle className={cx("bb", "b3")} cx="61" cy="67" r="1.1" />
          <circle className={cx("bb", "b4")} cx="65" cy="62.5" r=".8" />
          <circle className={cx("bb", "b5")} cx="60" cy="63.5" r=".9" />
          <g transform="rotate(24 62 53)">
            <rect
              className={cx("gl")}
              x="38"
              y="12"
              width="4"
              height="84"
              fill="#fff"
            />
          </g>
        </g>
        <path
          className={cx("ol")}
          d="M53 36 L71 36 C71 54 69.6 64 62 71 C54.4 64 53 54 53 36 Z M62 71 L62 86.4"
        />
        <ellipse className={cx("ol")} cx="62" cy="88.2" rx="9.5" ry="2" />
        <path className={cx("hl")} d="M55.8 40 C55.8 52 56.6 60 58.6 65" />
        <g transform="translate(44 24)">
          <g className={cx("bt")}>
            <path
              className={cx("sk")}
              d="M-4.8 -40.4 Q-6.5 -40.4 -6.6 -38.6 L-8 -16 L8 -16 L6.6 -38.6 Q6.5 -40.4 4.8 -40.4 Z"
              fill={`url(#${uid}m)`}
            />
            <rect
              className={cx("sk")}
              x="-8.6"
              y="-16.4"
              width="17.2"
              height="3.4"
              rx="1.2"
              fill={`url(#${uid}m)`}
            />
            <path
              className={cx("sk")}
              d="M-7.6 -13 L7.6 -13 L2.6 -5 L2.2 .6 L-2.2 .6 L-2.6 -5 Z"
              fill={`url(#${uid}m)`}
            />
            <path
              className={cx("sk-hl")}
              d="M-4.4 -19 L-3.7 -37.4 M-3.9 -11.6 L-1.4 -7.4"
            />
          </g>
        </g>
        <Star cx={74} cy={31} r={4.6} className={cx("tw", "t1")} />
        <Star cx={50.5} cy={30} r={3} className={cx("tw", "t2")} />
      </g>
    </svg>
  );
}

/** 20px: 斜めの流れとグラスだけ（1 色）。 */
export function PourSmall({ uid }: { uid: string }): React.JSX.Element {
  return (
    <svg
      className={cx("l02s")}
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <defs>
        <clipPath id={`${uid}sc`}>
          <path d="M11 6.8 L19 6.8 C19 11.6 18 14.2 15 16 C12 14.2 11 11.6 11 6.8 Z" />
        </clipPath>
      </defs>
      <path
        className={cx("sst")}
        d="M1.6 2.2 C7 3.6 12.6 6.6 13.8 11 L14.3 15.4"
        pathLength="100"
        strokeWidth="1.5"
      />
      <g clipPath={`url(#${uid}sc)`}>
        <rect
          className={cx("slq")}
          x="10"
          y="8"
          width="10"
          height="9"
          fill="currentColor"
          stroke="none"
        />
      </g>
      <path
        d="M10.3 6.2 L19.7 6.2 C19.7 11.8 18.5 14.6 15 16.6 C11.5 14.6 10.3 11.8 10.3 6.2 Z M15 16.6 L15 21.5 M11.6 22 L18.4 22"
        strokeWidth="1.4"
      />
    </svg>
  );
}
