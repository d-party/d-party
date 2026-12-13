import { cx, Star } from "./artParts";

/**
 * ローディングの絵「乾杯」（大きい絵 · 20px の小さい絵）。共通の部品は `artParts.tsx`。
 * 色の違う 3 つのカクテルが同時にカチン。2 回目は 1 つが遅れ、追い付いてそろった時に光る。
 */

// 左は水色のブルーラグーン、中央はすみれ色、右は橙から赤へのサンセット。
const COCKTAILS = [
  ["a", "#c9ecff", "#7fc8f8", "#2f7fd8"],
  ["b", "#e6dbff", "#b388ff", "#6f43d6"],
  ["c", "#ffc9a3", "#ff9f43", "#f0445a"],
] as const;
const SPARK_ANGLES = [-74, -46, -18, 14, 42, 70];
const SPARK_COLORS = [
  "#7fc8f8",
  "#fff",
  "#b388ff",
  "#fff",
  "#ff9f43",
  "#ff6b81",
];

/** フルートグラス（足の中心 (50, 85)）。左右は translate で写す。 */
function Flute({ gradient }: { gradient: string }): React.JSX.Element {
  return (
    <>
      <path
        className={cx("lq")}
        d="M45 37 L55 37 C55 46.5 54 53 50 56.8 C46 53 45 46.5 45 37 Z"
        fill={`url(#${gradient})`}
      />
      <path className={cx("fz")} d="M45.2 37 L54.8 37" />
      <circle className={cx("bb")} cx="50.6" cy="54" r=".75" />
      <path
        className={cx("ol")}
        d="M44 30 L56 30 C56 45 54.8 53.2 50 58 C45.2 53.2 44 45 44 30 Z M50 58 L50 83.4"
      />
      <ellipse className={cx("ol")} cx="50" cy="85" rx="7" ry="1.6" />
      <path className={cx("hl")} d="M46.3 33 C46.3 42.5 46.8 48.5 48.1 52.4" />
    </>
  );
}

export function ToastArt({ uid }: { uid: string }): React.JSX.Element {
  return (
    <svg className={cx("l01")} viewBox="0 0 100 100" aria-hidden="true">
      <defs>
        {COCKTAILS.map(([v, top, mid, bot]) => (
          <linearGradient
            key={v}
            id={`${uid}q${v}`}
            x1="0"
            y1="0"
            x2="0"
            y2="1"
          >
            <stop offset="0" stopColor={top} />
            <stop offset=".55" stopColor={mid} />
            <stop offset="1" stopColor={bot} />
          </linearGradient>
        ))}
        <radialGradient id={`${uid}r`}>
          <stop offset="0" stopColor="#ffffff" stopOpacity=".7" />
          <stop offset=".45" stopColor="#d9c8ff" stopOpacity=".2" />
          <stop offset="1" stopColor="#d9c8ff" stopOpacity="0" />
        </radialGradient>
      </defs>
      <circle
        className={cx("glow")}
        cx="50"
        cy="24"
        r="16"
        fill={`url(#${uid}r)`}
      />
      <g className={cx("gx", "ga")}>
        <g transform="translate(-26 0)">
          <Flute gradient={`${uid}qa`} />
        </g>
      </g>
      <g className={cx("gx", "gc")}>
        <g transform="translate(26 0)">
          <Flute gradient={`${uid}qc`} />
        </g>
      </g>
      <g className={cx("gx", "gb")}>
        <Flute gradient={`${uid}qb`} />
      </g>
      {SPARK_ANGLES.map((a, i) => {
        const ring = i % 3 === 1;
        return (
          <g key={a} transform={`rotate(${a} 50 25)`}>
            <circle
              className={i % 2 ? cx("sp", "far") : cx("sp")}
              cx="50"
              cy="23"
              r={ring ? 1.9 : 1.45}
              fill={ring ? "none" : SPARK_COLORS[i]}
              stroke={ring ? SPARK_COLORS[i] : undefined}
              strokeWidth={ring ? 0.85 : undefined}
            />
          </g>
        );
      })}
      <Star cx={50} cy={17.5} r={6.5} className={cx("star")} />
    </svg>
  );
}

/** 20px: 2 つのフルートが傾いてカチン。 */
export function ToastSmall(): React.JSX.Element {
  return (
    <svg
      className={cx("l01s")}
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <g className={cx("a")}>
        <path d="M6.1 6 L10.9 6 C10.9 10.4 10.3 12.6 8.5 14 C6.7 12.6 6.1 10.4 6.1 6 Z M8.5 14 L8.5 21.6 M6 22.2 L11 22.2" />
        <path
          fill="currentColor"
          stroke="none"
          d="M6.6 8.6 L10.4 8.6 C10.3 10.9 9.8 12.2 8.5 13.3 C7.2 12.2 6.7 10.9 6.6 8.6 Z"
        />
      </g>
      <g className={cx("c")}>
        <path d="M13.1 6 L17.9 6 C17.9 10.4 17.3 12.6 15.5 14 C13.7 12.6 13.1 10.4 13.1 6 Z M15.5 14 L15.5 21.6 M13 22.2 L18 22.2" />
        <path
          fill="currentColor"
          stroke="none"
          d="M13.6 8.6 L17.4 8.6 C17.3 10.9 16.8 12.2 15.5 13.3 C14.2 12.2 13.7 10.9 13.6 8.6 Z"
        />
      </g>
      <Star cx={12} cy={2.7} r={2.6} className={cx("st")} fill="currentColor" />
    </svg>
  );
}
