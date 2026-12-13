/**
 * ローディングの絵（SVG）の共通の部品。絵は `ToastArt.tsx`（乾杯）· `PourArt.tsx`（注ぐ）·
 * `TowerArt.tsx`（シャンパンタワー）。デザインの L01-04-build.mjs の組み立てを写したもの。座標 · 形を
 * 変えるときはデザインの方と揃える。動きは `loader.css`。
 *
 * - 大きい絵（`*Art`）は 160px と 64px で使う（64px では `.md` が線を太くし、細部を消す）。
 * - 小さい絵（`*Small`）は 20px。ボタンの中で使うので、`currentColor`（白）の 1 色。
 * - `uid` はグラデーション · クリップの id の頭（`useId` から作る）。同じページに複数あってもぶつからない。
 */

/** `loader.css` の class の名前の頭。CSS Modules を使わない（Shadow DOM の中でも使う）ので、名前がぶつからないよう付ける。 */
const PREFIX = "dpl-";

/** class の名前（`loader.css`。頭の `dpl-` を除いた名前）をつなぐ。 */
export function cx(...names: string[]): string {
  return names.map((n) => PREFIX + n).join(" ");
}

export const f = (n: number): string => String(+n.toFixed(2));

/** 4 つの角の星（凹んだ菱形）。 */
export function Star({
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
export function LiquidStops(): React.JSX.Element {
  return (
    <>
      <stop className={cx("q1")} offset="0" />
      <stop className={cx("q2")} offset=".55" />
      <stop className={cx("q3")} offset="1" />
    </>
  );
}

export type LiquidArtProps = {
  uid: string;
  color: LiquidColor;
  /** 色の時計の 1 周の区切り（グラスが空で、流れもまだ出ていない時）。ここで次の色に替える。 */
  onRefill?: () => void;
};

/** `data-lq-clock` の付いた要素の animationiteration だけを拾う（ほかの要素の周は無視）。 */
export function onClock(
  onRefill: (() => void) | undefined,
): React.AnimationEventHandler<SVGSVGElement> | undefined {
  if (!onRefill) return undefined;
  return (e) => {
    if (e.target instanceof Element && e.target.hasAttribute("data-lq-clock")) {
      onRefill();
    }
  };
}
