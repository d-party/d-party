/**
 * 統計のグラフの動きの合図（デザインの Stats.dc.html の `is-run` · `is-done`）。数字の数え上げは
 * `components/motion/countUp.ts`。
 */

const REDUCE = "(prefers-reduced-motion: reduce)";
/** 読み込み直後に見えているグラフは、上の要素が出そろうまで待ってから伸ばす。 */
const RUN_AFTER_MOUNT_MS = 900;
/** 早送り（1.8 秒）が済んだころ。 */
const DONE_AFTER_RUN_MS = 2400;

const reduced = (): boolean => window.matchMedia(REDUCE).matches;

/**
 * 3 割ほど見えたら `data-run`（棒が伸びる · 早送りが走る）、その 2.4 秒後に `data-done` を付ける。
 * 動きを減らす設定では、すぐ両方を付ける（最終の姿）。
 *
 * ```tsx
 * <section ref={runOnView}>…</section>
 * ```
 */
export function runOnView(el: HTMLElement | null): (() => void) | void {
  if (!el) return;
  if (reduced() || typeof IntersectionObserver === "undefined") {
    el.setAttribute("data-run", "");
    el.setAttribute("data-done", "");
    return;
  }
  const mountedAt = performance.now();
  const timers: number[] = [];
  const observer = new IntersectionObserver(
    (entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      const wait = Math.max(
        0,
        mountedAt + RUN_AFTER_MOUNT_MS - performance.now(),
      );
      timers.push(
        window.setTimeout(() => el.setAttribute("data-run", ""), wait),
        window.setTimeout(
          () => el.setAttribute("data-done", ""),
          wait + DONE_AFTER_RUN_MS,
        ),
      );
    },
    { threshold: 0.3 },
  );
  observer.observe(el);
  return () => {
    observer.disconnect();
    timers.forEach((id) => window.clearTimeout(id));
  };
}
