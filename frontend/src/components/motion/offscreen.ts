/**
 * 画面の外にある無限の動きを止める（デザインの `[data-loop]` · `.is-idle`）。無限に続く動きは
 * ページあたり 6 個まで（背景の光で 1 個）。
 *
 * - CSS アニメーション: 入れ物の `ref` に `pauseWhenOffscreen` を渡す（サーバーコンポーネントからは
 *   `components/motion/Loop.tsx` の `<Loop>` で包む）。
 * - スクリプトで回す動き（`setInterval` · `requestAnimationFrame`）: `whileOnscreen` で、見えている間だけ回す。
 */

/** いま `el` が画面（ビューポート）に少しでも入っているか。大きさの無い要素（`display: none`）は入っていない。 */
export function inViewport(el: Element): boolean {
  const r = el.getBoundingClientRect();
  return r.width + r.height > 0 && r.top < window.innerHeight && r.bottom > 0;
}

/** `el` が画面に入る · 出るたびに `onChange` を呼ぶ。監視をやめる関数を返す。 */
function watchOnscreen(
  el: Element,
  onChange: (visible: boolean) => void,
): () => void {
  if (typeof IntersectionObserver === "undefined") {
    onChange(true);
    return () => {};
  }
  const observer = new IntersectionObserver((entries) => {
    const entry = entries.at(-1);
    if (entry) onChange(entry.isIntersecting);
  });
  observer.observe(el);
  return () => observer.disconnect();
}

/**
 * React 19 の片付けを返す ref にそのまま渡す:
 *
 * ```tsx
 * <div ref={pauseWhenOffscreen}>…ループする CSS の動き…</div>
 * ```
 *
 * 画面外の間は入れ物に `data-idle` が付き、`globals.css` が入れ物と中身（`::before` · `::after` も）の
 * `animation-play-state` を止める。
 */
export function pauseWhenOffscreen(el: Element | null): (() => void) | void {
  if (!el) return;
  const unwatch = watchOnscreen(el, (visible) =>
    el.toggleAttribute("data-idle", !visible),
  );
  return () => {
    unwatch();
    el.removeAttribute("data-idle");
  };
}

/**
 * `el` が画面に入っている間だけ `start` で動きを回す（入るたびに呼び、出たら `start` が返した関数で止める）。
 * 片付け（監視をやめて止める）を返す。
 *
 * ```ts
 * whileOnscreen(el, () => {
 *   const timer = setInterval(tick, 100);
 *   return () => clearInterval(timer);
 * });
 * ```
 */
export function whileOnscreen(
  el: Element,
  start: () => () => void,
): () => void {
  let stop: (() => void) | undefined;
  const unwatch = watchOnscreen(el, (visible) => {
    if (visible && !stop) stop = start();
    else if (!visible && stop) {
      stop();
      stop = undefined;
    }
  });
  return () => {
    unwatch();
    stop?.();
    stop = undefined;
  };
}
