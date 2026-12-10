/**
 * 看板の時計。各画面の時刻を、その画面の再生バーの位置（CSS アニメーションが動かす `transform`）から読む。
 * そろっていれば同じ値になり、遅れた画面だけが遅れた値を出す。
 *
 * バーの中央（50%）= 12:00。1 周で進む量（37.848%）= スキップで戻る量 = 10 秒にとるので、時刻はほぼ
 * 1 秒に 1 ずつ進む（`Sync.module.css` の `bar-*` の値と組みになっている）。
 *
 * 入れ物の中の `[data-sync]`（入れ物そのものでもよい）ごとに、`[data-src]`（読むバー）と
 * `[data-tc]`（書く時刻）を 1 つずつ持たせる。
 */

const SECONDS_PER_PERCENT = 10 / 37.848;

const pad = (n: number): string => String(n).padStart(2, "0");

type Clock = { fill: HTMLElement; out: Text };

/** `fill` の位置から「mm:ss」。見えていない（幅 0）なら `null`。 */
function readTime(fill: HTMLElement): string | null {
  const width = fill.offsetWidth;
  if (!width) return null;
  const matrix = getComputedStyle(fill).transform;
  let tx = 0;
  if (matrix && matrix !== "none") {
    const values = matrix.match(/-?\d*\.?\d+(?:e-?\d+)?/g);
    if (values && values.length >= 6) tx = parseFloat(values[4]);
  }
  const percent = Math.min(100, Math.max(0, 100 + (tx / width) * 100));
  const seconds = Math.floor(720 + (percent - 50) * SECONDS_PER_PERCENT + 1e-6);
  return `${pad(Math.floor(seconds / 60))}:${pad(seconds % 60)}`;
}

function clocksIn(root: HTMLElement): Clock[] {
  const boxes = root.matches("[data-sync]")
    ? [root]
    : Array.from(root.querySelectorAll<HTMLElement>("[data-sync]"));
  return boxes.flatMap((box) => {
    const fill = box.querySelector<HTMLElement>("[data-src]");
    // 時刻はサーバーで描いた文字（React の持つテキストノード）を書き換える。
    const out = box.querySelector("[data-tc]")?.firstChild;
    return fill && out instanceof Text ? [{ fill, out }] : [];
  });
}

/**
 * `root` が画面に入っている間だけ、0.1 秒ごとに時刻を書く（画面外では `setInterval` も止める）。
 * 動きを減らす設定では動かさない（バーも止まっているので、時刻は 12:00 のまま）。片付けを返す。
 */
export function runSyncClock(root: HTMLElement): () => void {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    return () => {};
  }
  const clocks = clocksIn(root);
  if (clocks.length === 0) return () => {};
  let timer: ReturnType<typeof setInterval> | undefined;
  const tick = (): void => {
    for (const clock of clocks) {
      const text = readTime(clock.fill);
      if (text && clock.out.data !== text) clock.out.data = text;
    }
  };
  const observer = new IntersectionObserver((entries) => {
    const visible = entries.at(-1)?.isIntersecting ?? false;
    if (visible && !timer) timer = setInterval(tick, 100);
    if (!visible && timer) {
      clearInterval(timer);
      timer = undefined;
    }
  });
  observer.observe(root);
  return () => {
    observer.disconnect();
    clearInterval(timer);
    for (const clock of clocks) clock.out.data = "12:00";
  };
}
