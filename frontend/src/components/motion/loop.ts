/**
 * 画面の外にある無限の動きを止める（デザインの `[data-loop]` · `.is-idle`）。
 *
 * ループする CSS アニメーションの入れ物の `ref` にそのまま渡す（React 19 の片付けを返す ref）:
 *
 * ```tsx
 * <div ref={pauseWhenOffscreen}>…ループする中身…</div>
 * ```
 *
 * 画面外の間は入れ物に `data-idle` が付き、`globals.css` が入れ物と中身（`::before` · `::after` も）の
 * `animation-play-state` を止める。スクリプトで回す動き（`setInterval` · `requestAnimationFrame`）は、
 * `el.hasAttribute("data-idle")` の間は進めない。無限に続く動きはページあたり 6 個まで（背景の光で 1 個）。
 */
export function pauseWhenOffscreen(el: Element | null): (() => void) | void {
  if (!el || typeof IntersectionObserver === "undefined") return;
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      entry.target.toggleAttribute("data-idle", !entry.isIntersecting);
    }
  });
  observer.observe(el);
  return () => {
    observer.disconnect();
    el.removeAttribute("data-idle");
  };
}
