import { formatCount } from "@/lib/format";

import { inViewport } from "./offscreen";

/** 数え上げの長さ（ミリ秒）。終わりにゆっくりになる（easeOutQuart）。 */
const COUNT_MS = 1700;

/** 祖先の不透明度を掛け合わせた、いま見えている濃さ（0〜1）。 */
function shownOpacity(el: HTMLElement): number {
  let opacity = 1;
  for (let node: HTMLElement | null = el; node; node = node.parentElement) {
    opacity *= Number(getComputedStyle(node).opacity);
  }
  return opacity;
}

/**
 * 見えたら 0 から `data-count` まで数え上げる（1.7 秒 · 終わりをゆるめる）。`data-wait`（ミリ秒）で
 * 始まりを遅らせる。中身は最初から最終の値（`formatCount` の書式）で描いておくので、スクリプトが
 * 動かなくても正しい数が見える。React 19 の片付けを返す ref に、そのまま渡す。
 *
 * ```tsx
 * <p data-count={value} data-wait={500} ref={countUp}>{formatCount(value)}</p>
 * ```
 *
 * - すでに見えている数字は数え直さない（最終の値 → 0 → 数え上げ、と跳ねないように）。`<Reveal>` の中は
 *   その Reveal が隠さずに見せるもの（画面に入っている。ref は子から先に付くので、Reveal がまだ決めて
 *   いなければ Reveal と同じ規則で見る）、それ以外は hydrate より先に登場の動き（`.enter` など）が
 *   済んで、祖先を合わせた不透明度が半分を超えているもの。
 * - 書き換えるのは React の持つテキストノードの値だけ（ノードを置き換えない）。
 * - 動きを減らす設定では数えない（最初から最終の値）。
 */
export function countUp(el: HTMLElement | null): (() => void) | void {
  if (!el) return;
  const to = Number(el.dataset.count);
  const text = el.firstChild;
  if (!(to > 0) || !(text instanceof Text)) return;
  if (
    window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
    typeof IntersectionObserver === "undefined"
  ) {
    return;
  }
  const reveal = el.closest<HTMLElement>("[data-reveal]");
  if (reveal) {
    const shown =
      reveal.hasAttribute("data-in") ||
      (!reveal.hasAttribute("data-out") && inViewport(reveal));
    if (shown) return;
  } else if (shownOpacity(el) > 0.5) return;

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
        text.nodeValue = formatCount(Math.round(to * (1 - (1 - k) ** 4)));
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
    text.nodeValue = formatCount(to);
  };
}
