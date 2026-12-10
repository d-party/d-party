/**
 * 統計のグラフの動きの合図（デザインの Stats.dc.html の `is-run` · `is-done` · `data-count`）。
 * どちらも React 19 の片付けを返す ref に、そのまま渡す（関数は 1 つなので、描き直しで掛け直さない）。
 */

const REDUCE = "(prefers-reduced-motion: reduce)";
/** 読み込み直後に見えているグラフは、上の要素が出そろうまで待ってから伸ばす。 */
const RUN_AFTER_MOUNT_MS = 900;
/** 早送り（1.8 秒）が済んだころ。 */
const DONE_AFTER_RUN_MS = 2400;
const COUNT_MS = 1700;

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

const format = (value: number): string => value.toLocaleString("ja-JP");

/**
 * 見えたら 0 から `data-count` まで数え上げる（1.7 秒 · 終わりをゆるめる）。`data-wait`（ミリ秒）で
 * 始まりを遅らせる。中身は最初から最終の値（`format` と同じ書式）で描いておく。
 *
 * - すでに見えている数字（hydrate より先に描かれて、登場の動きが済んだもの）は数え直さない
 *   （最終の値 → 0 → 数え上げ、と跳ねないように）。
 * - 書き換えるのは React の持つテキストノードの値だけ（ノードを置き換えない）。
 *
 * ```tsx
 * <p data-count={value} data-wait={500} ref={countUp}>{format(value)}</p>
 * ```
 */
export function countUp(el: HTMLElement | null): (() => void) | void {
  if (!el) return;
  const to = Number(el.dataset.count);
  const text = el.firstChild;
  if (!(to > 0) || !(text instanceof Text)) return;
  if (reduced() || typeof IntersectionObserver === "undefined") return;
  const host = el.closest<HTMLElement>(".enter, [data-reveal]") ?? el;
  if (Number(getComputedStyle(host).opacity) > 0.5) return;

  const wait = Number(el.dataset.wait ?? 0);
  let frame = 0;
  const observer = new IntersectionObserver(
    (entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      const start = performance.now() + wait;
      text.nodeValue = "0";
      const step = (now: number): void => {
        const k = Math.min(1, Math.max(0, (now - start) / COUNT_MS));
        text.nodeValue = format(Math.round(to * (1 - (1 - k) ** 4)));
        if (k < 1) frame = requestAnimationFrame(step);
      };
      frame = requestAnimationFrame(step);
    },
    { rootMargin: "0px 0px -10% 0px" },
  );
  observer.observe(el);
  return () => {
    observer.disconnect();
    cancelAnimationFrame(frame);
    text.nodeValue = format(to);
  };
}
