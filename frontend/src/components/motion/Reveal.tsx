"use client";

import { inViewport } from "./offscreen";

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
 * - 隠すのは、その Reveal のスクリプトが動いて、まだ画面の外にあると分かった時だけ（`data-out`。
 *   `globals.css` の `[data-out]`）。サーバーの HTML は最初から見えている（スクリプトの読み込みに
 *   失敗しても本文は消えない）。hydrate の時点で画面に入っているものは、そのまま見せる（隠し直さない）。
 *   最初の画面に入るもの（ページの頭など）の登場は、スクリプトを待たない `.enter` で付ける
 *   （`components/ui/PageHead.tsx`）。
 * - 中にフォーカスが入ったら現す（Tab で画面の下の端へ送られた要素が、透明のままフォーカスを持たないように）。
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

/** 現す（`data-in` は、節の見出しの罫など、現れたときの飾りの合図にも使う）。 */
function show(el: Element): void {
  el.removeAttribute("data-out");
  el.setAttribute("data-in", "");
}

// 監視は全部の Reveal で 1 つ。現れたら外す（一度だけ）。
let observer: IntersectionObserver | null = null;

function observeOnce(el: Element): () => void {
  observer ??= new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        show(entry.target);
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
  if (typeof IntersectionObserver === "undefined" || inViewport(el)) {
    show(el);
    return;
  }
  el.setAttribute("data-out", "");
  return observeOnce(el);
}

/**
 * 中にフォーカスが入ったら、動かさずに一度で現れた姿にする（`data-instant`。まだ隠れていれば現し、
 * 浮き上がりの途中なら終わらせる）。動きの途中だと、WebKit ではフォーカスした要素へ寄せるスクロールが
 * 起きず、フォーカスが画面の外に残る。
 */
function revealOnFocus(e: React.FocusEvent<HTMLElement>): void {
  const el = e.currentTarget;
  el.setAttribute("data-instant", "");
  if (el.hasAttribute("data-out")) show(el);
  // 現れた姿を先に確定させてから、transition を戻す（戻したときに動き出さないように）。
  void el.offsetTop;
  requestAnimationFrame(() => el.removeAttribute("data-instant"));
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
      onFocus={revealOnFocus}
      className={className}
      style={delay ? { transitionDelay: `${delay}s` } : undefined}
      {...rest}
    >
      {children}
    </Tag>
  );
}
