"use client";

/**
 * スクロールで現れる（デザインの `.reveal`）。下から 24px 浮き上がりながら、0.7 秒でふわっと出る。
 *
 * ```tsx
 * <Reveal className="sec-head">…</Reveal>
 * <ul className="grid-3">
 *   {items.map((item, i) => (
 *     <Reveal as="li" key={item.id} delay={i * 0.08}>…</Reveal>
 *   ))}
 * </ul>
 * ```
 *
 * - 隠すのはスクリプトが動く時だけ（`globals.css` の `[data-reveal]`）。最初の画面に入るもの（ページの頭
 *   など）は、スクリプトを待たない `.enter` を使う（`components/ui/PageHead.tsx`）。
 * - 自分の `transform` · `opacity` を使うので、hover で浮くカード（`a.card`）には直接付けず、外側（`li`）に付ける。
 * - 動きを減らす設定では、最初から見えている。
 */

type RevealTag = "div" | "li" | "section" | "p" | "aside";

type RevealProps = {
  children: React.ReactNode;
  className?: string;
  /** 遅らせる秒数。並んだものを少しずつずらすとき（0.08 刻みが目安）。 */
  delay?: number;
  /** 描く要素。既定は div。 */
  as?: RevealTag;
  id?: string;
  "aria-labelledby"?: string;
};

// 監視は全部の Reveal で 1 つ。現れたら外す（一度だけ）。
let observer: IntersectionObserver | null = null;

function observeOnce(el: Element): () => void {
  observer ??= new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.setAttribute("data-in", "");
        observer?.unobserve(entry.target);
      }
    },
    { rootMargin: "0px 0px -10% 0px" },
  );
  observer.observe(el);
  return () => observer?.unobserve(el);
}

function revealRef(el: Element | null): (() => void) | void {
  if (!el) return;
  if (typeof IntersectionObserver === "undefined") {
    el.setAttribute("data-in", "");
    return;
  }
  return observeOnce(el);
}

export function Reveal({
  children,
  className,
  delay = 0,
  as: Tag = "div",
  ...rest
}: RevealProps): React.JSX.Element {
  return (
    <Tag
      ref={revealRef}
      data-reveal=""
      className={className}
      style={delay ? { transitionDelay: `${delay}s` } : undefined}
      {...rest}
    >
      {children}
    </Tag>
  );
}
