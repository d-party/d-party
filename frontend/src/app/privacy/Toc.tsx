"use client";

import { useCallback, useState } from "react";
import { ChevronDown, List } from "lucide-react";

import { cn } from "@d-party/ui";

import styles from "./privacy.module.css";

export type TocItem = {
  /** 節の要素の id（`<section id>`）。 */
  id: string;
  title: string;
};

/** 読んでいる節と、その行の位置（目次の枠の上からの px）· 赤い線の長さ（0〜1）。 */
type Mark = { cur: number; y: number | null; fill: number };

const two = (n: number): string => String(n).padStart(2, "0");

/**
 * 目次。読んでいる節を追う。
 *
 * - PC（861px 以上）: 本文の左に貼り付く。縦の線が読んでいる節まで赤く伸び、白い玉がその行に止まる。
 *   いまの節のリンクに `aria-current="location"`。
 * - それより狭い画面: 本文の上に畳んだ目次（`<details>`）。
 *
 * 「読んでいる節」は、画面の上から 12%〜40% の帯にかかっている節のうち、いちばん下のもの
 * （短い節が続く終わりのほうでも、最後の節まで届くように）。
 */
export function Toc({ items }: { items: TocItem[] }): React.JSX.Element {
  const [mark, setMark] = useState<Mark>({ cur: 0, y: null, fill: 0 });

  // 目次の枠に付ける ref（React 19 の片付けを返す ref）。節の出入りと、枠の大きさの変化を見る。
  const watch = useCallback(
    (box: HTMLDivElement | null): (() => void) | void => {
      if (!box || typeof IntersectionObserver === "undefined") return;
      const links = Array.from(box.querySelectorAll("a"));
      const sections = items
        .map(({ id }) => document.getElementById(id))
        .filter((el) => el !== null);
      const seen = new Set<Element>();
      let cur = 0;

      // 玉を、いまの節の行の真ん中へ。赤い線はそこまで伸ばす。
      const place = (): void => {
        const link = links[cur];
        // 狭い画面では枠ごと隠れている（高さが 0）。
        if (!link || !box.offsetHeight) return;
        const y = link.offsetTop + link.offsetHeight / 2;
        const fill = Math.min(
          1,
          Math.max(0, (y - 6) / Math.max(1, box.offsetHeight - 12)),
        );
        setMark((prev) =>
          prev.cur === cur && prev.y === y && prev.fill === fill
            ? prev
            : { cur, y, fill },
        );
        // 画面が低くて目次が中でスクロールするときは、いまの行を見える所へ寄せる。
        const nav = box.parentElement;
        if (nav && nav.scrollHeight > nav.clientHeight) {
          const top = box.offsetTop + link.offsetTop;
          const bottom = top + link.offsetHeight;
          if (top < nav.scrollTop) nav.scrollTop = top - 8;
          else if (bottom > nav.scrollTop + nav.clientHeight)
            nav.scrollTop = bottom - nav.clientHeight + 8;
        }
      };

      const spy = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting) seen.add(entry.target);
            else seen.delete(entry.target);
          }
          let last = -1;
          sections.forEach((el, i) => {
            if (seen.has(el)) last = i;
          });
          if (last < 0 || last === cur) return;
          cur = last;
          place();
        },
        { rootMargin: "-12% 0px -60% 0px" },
      );
      for (const el of sections) spy.observe(el);

      // 書体の読み込みや幅の変化で行の高さが変わったら、玉を置き直す（付けた直後にも 1 度呼ばれる）。
      const resize = new ResizeObserver(place);
      resize.observe(box);

      return () => {
        spy.disconnect();
        resize.disconnect();
      };
    },
    [items],
  );

  const { cur, y, fill } = mark;

  return (
    <>
      <nav
        className={cn(styles.toc, "enter-fade")}
        aria-label="目次"
        style={{ animationDelay: "0.5s" }}
      >
        <p className={styles.tocTop}>
          <span className={styles.tocLabel}>目次</span>
          <span className={styles.tocPos} aria-hidden="true">
            {two(cur + 1)} / {items.length}
          </span>
        </p>
        <div className={styles.tocIn} ref={watch}>
          <span className={styles.rail} aria-hidden="true">
            <i style={{ transform: `scaleY(${fill.toFixed(4)})` }} />
          </span>
          <span
            className={styles.dot}
            aria-hidden="true"
            style={
              y === null
                ? undefined
                : { opacity: 1, transform: `translateY(${y.toFixed(1)}px)` }
            }
          />
          <ol className={styles.tocList}>
            {items.map(({ id, title }, i) => (
              <li key={id}>
                <a
                  href={`#${id}`}
                  className={i < cur ? styles.past : undefined}
                  aria-current={i === cur ? "location" : undefined}
                >
                  <span className={styles.tocNo}>{two(i + 1)}</span>
                  <span>{title}</span>
                </a>
              </li>
            ))}
          </ol>
        </div>
      </nav>

      <nav className={styles.tocM} aria-label="目次">
        <details>
          <summary>
            <List aria-hidden="true" strokeWidth={2} />
            目次
            <ChevronDown
              className={styles.chev}
              aria-hidden="true"
              strokeWidth={2.2}
            />
          </summary>
          <ol>
            {items.map(({ id, title }, i) => (
              <li key={id}>
                <a href={`#${id}`}>
                  <span className={styles.tocNo}>{two(i + 1)}</span>
                  <span>{title}</span>
                </a>
              </li>
            ))}
          </ol>
        </details>
      </nav>
    </>
  );
}
