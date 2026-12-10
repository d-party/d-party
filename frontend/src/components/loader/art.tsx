import s from "./Loader.module.css";

/**
 * ローディングの絵（SVG）。デザインの L01-04-build.mjs の組み立てを写したもの。座標 · 形を変えるときは
 * デザインの方と揃える。動きは `Loader.module.css`。
 *
 * - 大きい絵（`*Art`）は 160px と 64px で使う（64px では `.md` が線を太くし、細部を消す）。
 * - 小さい絵（`*Small`）は 20px。ボタンの中で使うので、`currentColor`（白）の 1 色。
 * - `uid` はグラデーション · クリップの id の頭（`useId` から作る）。同じページに複数あってもぶつからない。
 */

/** class の名前（CSS Modules）をつなぐ。 */
function cx(...names: string[]): string {
  return names.map((n) => s[n]).join(" ");
}

const f = (n: number): string => String(+n.toFixed(2));

/** 4 つの角の星（凹んだ菱形）。 */
function Star({
  cx: x,
  cy: y,
  r,
  className,
  fill = "#fff",
}: {
  cx: number;
  cy: number;
  r: number;
  className: string;
  fill?: string;
}): React.JSX.Element {
  const k = 0.16 * r;
  const d = `M${f(x)} ${f(y - r)} Q${f(x + k)} ${f(y - k)} ${f(x + r)} ${f(y)} Q${f(x + k)} ${f(y + k)} ${f(x)} ${f(y + r)} Q${f(x - k)} ${f(y + k)} ${f(x - r)} ${f(y)} Q${f(x - k)} ${f(y - k)} ${f(x)} ${f(y - r)} Z`;
  return <path className={className} fill={fill} d={d} />;
}

/** 注ぐ · タワーの液の色（注ぎ直すたびに 3 つから選ぶ）。 */
export type LiquidColor = "lq-a" | "lq-b" | "lq-c";
export const LIQUID_COLORS: readonly LiquidColor[] = ["lq-a", "lq-b", "lq-c"];

/** 液のグラデーション（色は svg の `lq-*` の class が CSS 変数で決める）。 */
function LiquidStops(): React.JSX.Element {
  return (
    <>
      <stop className={s.q1} offset="0" />
      <stop className={s.q2} offset=".55" />
      <stop className={s.q3} offset="1" />
    </>
  );
}

// ============================================================ 乾杯
// 色の違う 3 つのカクテルが同時にカチン。2 回目は 1 つが遅れ、追い付いてそろった時に光る。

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
        className={s.lq}
        d="M45 37 L55 37 C55 46.5 54 53 50 56.8 C46 53 45 46.5 45 37 Z"
        fill={`url(#${gradient})`}
      />
      <path className={s.fz} d="M45.2 37 L54.8 37" />
      <circle className={s.bb} cx="50.6" cy="54" r=".75" />
      <path
        className={s.ol}
        d="M44 30 L56 30 C56 45 54.8 53.2 50 58 C45.2 53.2 44 45 44 30 Z M50 58 L50 83.4"
      />
      <ellipse className={s.ol} cx="50" cy="85" rx="7" ry="1.6" />
      <path className={s.hl} d="M46.3 33 C46.3 42.5 46.8 48.5 48.1 52.4" />
    </>
  );
}

export function ToastArt({ uid }: { uid: string }): React.JSX.Element {
  return (
    <svg className={s.l01} viewBox="0 0 100 100" aria-hidden="true">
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
        className={s.glow}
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
              className={i % 2 ? cx("sp", "far") : s.sp}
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
      <Star cx={50} cy={17.5} r={6.5} className={s.star} />
    </svg>
  );
}

/** 20px: 2 つのフルートが傾いてカチン。 */
export function ToastSmall(): React.JSX.Element {
  return (
    <svg
      className={s.l01s}
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <g className={s.a}>
        <path d="M6.1 6 L10.9 6 C10.9 10.4 10.3 12.6 8.5 14 C6.7 12.6 6.1 10.4 6.1 6 Z M8.5 14 L8.5 21.6 M6 22.2 L11 22.2" />
        <path
          fill="currentColor"
          stroke="none"
          d="M6.6 8.6 L10.4 8.6 C10.3 10.9 9.8 12.2 8.5 13.3 C7.2 12.2 6.7 10.9 6.6 8.6 Z"
        />
      </g>
      <g className={s.c}>
        <path d="M13.1 6 L17.9 6 C17.9 10.4 17.3 12.6 15.5 14 C13.7 12.6 13.1 10.4 13.1 6 Z M15.5 14 L15.5 21.6 M13 22.2 L18 22.2" />
        <path
          fill="currentColor"
          stroke="none"
          d="M13.6 8.6 L17.4 8.6 C17.3 10.9 16.8 12.2 15.5 13.3 C14.2 12.2 13.7 10.9 13.6 8.6 Z"
        />
      </g>
      <Star cx={12} cy={2.7} r={2.6} className={s.st} fill="currentColor" />
    </svg>
  );
}

// ============================================================ 注ぐ
// 銀のシェーカーから注がれて満ち、きらめいて空に戻る。液面の動き（data-lq-clock）が色の時計。

type LiquidArtProps = {
  uid: string;
  color: LiquidColor;
  /** 色の時計の 1 周の区切り（グラスが空で、流れもまだ出ていない時）。ここで次の色に替える。 */
  onRefill?: () => void;
};

/** `data-lq-clock` の付いた要素の animationiteration だけを拾う（ほかの要素の周は無視）。 */
function onClock(
  onRefill: (() => void) | undefined,
): React.AnimationEventHandler<SVGSVGElement> | undefined {
  if (!onRefill) return undefined;
  return (e) => {
    if (e.target instanceof Element && e.target.hasAttribute("data-lq-clock")) {
      onRefill();
    }
  };
}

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
          className={s.strm}
          d="M44.6 24.8 C49 27.5 55 29 58 37 L60 69"
          pathLength="100"
        />
        <g clipPath={`url(#${uid}c)`}>
          <g className={s.lqr} data-lq-clock="">
            <rect x="50" y="39" width="24" height="34" fill={`url(#${uid}q)`} />
            <rect
              className={s.fz}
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
              className={s.gl}
              x="38"
              y="12"
              width="4"
              height="84"
              fill="#fff"
            />
          </g>
        </g>
        <path
          className={s.ol}
          d="M53 36 L71 36 C71 54 69.6 64 62 71 C54.4 64 53 54 53 36 Z M62 71 L62 86.4"
        />
        <ellipse className={s.ol} cx="62" cy="88.2" rx="9.5" ry="2" />
        <path className={s.hl} d="M55.8 40 C55.8 52 56.6 60 58.6 65" />
        <g transform="translate(44 24)">
          <g className={s.bt}>
            <path
              className={s.sk}
              d="M-4.8 -40.4 Q-6.5 -40.4 -6.6 -38.6 L-8 -16 L8 -16 L6.6 -38.6 Q6.5 -40.4 4.8 -40.4 Z"
              fill={`url(#${uid}m)`}
            />
            <rect
              className={s.sk}
              x="-8.6"
              y="-16.4"
              width="17.2"
              height="3.4"
              rx="1.2"
              fill={`url(#${uid}m)`}
            />
            <path
              className={s.sk}
              d="M-7.6 -13 L7.6 -13 L2.6 -5 L2.2 .6 L-2.2 .6 L-2.6 -5 Z"
              fill={`url(#${uid}m)`}
            />
            <path
              className={s["sk-hl"]}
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
      className={s.l02s}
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
        className={s.sst}
        d="M1.6 2.2 C7 3.6 12.6 6.6 13.8 11 L14.3 15.4"
        pathLength="100"
        strokeWidth="1.5"
      />
      <g clipPath={`url(#${uid}sc)`}>
        <rect
          className={s.slq}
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

// ============================================================ シャンパンタワー
// 上の段から順に満ちてあふれ、下の段へ流れる。1 段目の液の動き（data-lq-clock）が色の時計。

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
          <stop className={s.q2} offset="0" stopOpacity="0" />
          <stop className={s.q2} offset="1" />
        </linearGradient>
        <radialGradient id={`${uid}r`}>
          <stop className={s.q2} offset="0" stopOpacity=".3" />
          <stop className={s.q2} offset="1" stopOpacity="0" />
        </radialGradient>
        <clipPath id={`${uid}c`}>
          <path d="M-10.4 .7 L10.4 .7 C10 5 5.3 7.8 0 7.8 C-5.3 7.8 -10 5 -10.4 .7 Z" />
        </clipPath>
      </defs>
      <ellipse
        className={s.glow}
        cx="50"
        cy="56"
        rx="46"
        ry="38"
        fill={`url(#${uid}r)`}
      />
      <g transform="translate(50 62) scale(1.12) translate(-50 -62)">
        <path
          className={s.pour}
          d="M50 6 L50 43"
          stroke={`url(#${uid}s)`}
          pathLength="100"
        />
        <g className={s.dr}>
          <path
            className={s.d1}
            d="M39.3 36.6 C38.7 40 38.5 44 38.5 57"
            pathLength="100"
          />
          <path
            className={s.d1}
            d="M60.7 36.6 C61.3 40 61.5 44 61.5 57"
            pathLength="100"
          />
          <path
            className={s.d2}
            d="M27.8 52.6 C27.2 56 27 60 27 73"
            pathLength="100"
          />
          <path className={s.d2} d="M50 53.2 L50 73" pathLength="100" />
          <path
            className={s.d2}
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
                    className={s.fz}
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
        <g className={s.ol}>
          {TOWER.map(([x, y]) => (
            <g key={`${x} ${y}`} transform={`translate(${x} ${y})`}>
              <path d={COUPE} />
              <ellipse cx="0" cy="15" rx="5" ry="1" />
              <path className={s.hl} d="M-8 2.2 C-7 4.6 -5 6 -2.6 6.7" />
            </g>
          ))}
        </g>
        <Star cx={63.5} cy={31} r={4.2} className={s.tw} />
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
      className={s.l03s}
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
              className={s[tier]}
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
