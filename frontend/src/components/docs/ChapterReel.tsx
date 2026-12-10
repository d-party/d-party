"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowRight } from "lucide-react";

import { cn } from "@d-party/ui";

import { pauseWhenOffscreen } from "@/components/motion/loop";
import { Reveal } from "@/components/motion/Reveal";

import { CHAPTER_ART, chapterNo } from "./chapterArt";
import { DOC_CHAPTERS, docPath } from "./chapters";
import styles from "./DocsIndex.module.css";

const LAST = DOC_CHAPTERS.length - 1;

// 自動送りは、スクリプトが動いてから始める（線が伸び切った合図を React が受け取れるように）。
// 画面の外では止まる（globals.css の [data-idle]）。
function startReel(el: HTMLElement | null): (() => void) | void {
  if (!el) return;
  el.setAttribute("data-run", "");
  return pauseWhenOffscreen(el);
}

/**
 * 目次: 章を動画のチャプターのように並べる。上に章の数に区切った再生バー、下に章のカード。
 *
 * 再生ヘッドが 1 章ずつ進む（1 章 2.8 秒。CSS のアニメーションの終わりで次の章へ）。章のカードに触れる /
 * フォーカスすると、その章の頭へ移って止まる（シーク）。離れると、その章から進み直す。左のボタンで
 * 自動送りを止められる。再生バーは飾りで（`aria-hidden`）、章へのリンクは下のカード。
 * 動きを減らす設定では自動送りをせず、ボタンも出さない。
 */
export function ChapterReel(): React.JSX.Element {
  const [cur, setCur] = useState(0);
  // 同じ章へ移り直したときも線の伸びを頭からやり直すための番号（key に使う）。
  const [run, setRun] = useState(0);
  const [hold, setHold] = useState(false);
  const [paused, setPaused] = useState(false);
  const rewind = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(rewind.current), []);

  const seek = (i: number): void => {
    window.clearTimeout(rewind.current);
    setCur(i);
    setRun((n) => n + 1);
  };
  const onFillEnd = (i: number): void => {
    if (i !== cur) return;
    if (i < LAST) seek(i + 1);
    // 最後の章の終わり: 少し止まってから頭へ戻る。
    else rewind.current = window.setTimeout(() => seek(0), 1600);
  };
  const grab = (i: number): void => {
    if (hold && i === cur) return;
    setHold(true);
    seek(i);
  };
  const release = (): void => setHold(false);

  return (
    <div
      ref={startReel}
      className={cn(
        styles.chapters,
        paused && styles.isPaused,
        hold && styles.isHold,
      )}
      onMouseLeave={release}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) release();
      }}
    >
      <Reveal className={styles.chap}>
        <button
          className={styles.chapPp}
          type="button"
          aria-pressed={paused}
          aria-label="章の自動送りを止める"
          onClick={() => setPaused((p) => !p)}
        >
          <svg
            className={styles.iPause}
            viewBox="0 0 24 24"
            fill="currentColor"
            aria-hidden="true"
          >
            <rect x="6" y="5" width="4" height="14" rx="1" />
            <rect x="14" y="5" width="4" height="14" rx="1" />
          </svg>
          <svg
            className={styles.iPlay}
            viewBox="0 0 24 24"
            fill="currentColor"
            aria-hidden="true"
          >
            <path d="M8 5.2v13.6a.8.8 0 0 0 1.2.7l10.6-6.8a.8.8 0 0 0 0-1.4L9.2 4.5A.8.8 0 0 0 8 5.2Z" />
          </svg>
        </button>
        <div className={styles.chapBar} aria-hidden="true">
          {DOC_CHAPTERS.map((chapter, i) => (
            <span
              key={chapter.slug}
              className={cn(
                styles.seg,
                i < cur && styles.isDone,
                i === cur && styles.isCur,
                i === cur && hold && styles.isHover,
              )}
              onMouseEnter={() => grab(i)}
            >
              <span className={styles.segHit}>
                <span className={styles.segLine}>
                  <i
                    key={i === cur ? run : "rest"}
                    className={styles.segFill}
                    onAnimationEnd={() => onFillEnd(i)}
                  />
                </span>
                <i key={i === cur ? run : "rest"} className={styles.segRun} />
              </span>
              <span className={styles.segLab}>
                <span className={cn(styles.segNo, "num")}>{chapterNo(i)}</span>
                <span className={styles.segName}>{chapter.title}</span>
              </span>
            </span>
          ))}
        </div>
        <p className={styles.chapTime} aria-hidden="true">
          <span>{chapterNo(cur)}</span> <span>/ {chapterNo(LAST)}</span>
        </p>
        <p className={styles.chapNow} aria-hidden="true">
          {DOC_CHAPTERS[cur].title}
        </p>
      </Reveal>

      <ol className={styles.chGrid}>
        {DOC_CHAPTERS.map((chapter, i) => {
          const { icon: Icon, color } = CHAPTER_ART[chapter.slug];
          return (
            <Reveal
              as="li"
              key={chapter.slug}
              delay={(i % 3) * 0.06}
              className={cn(
                i < cur && styles.isDone,
                i === cur && styles.isCur,
              )}
            >
              <Link
                className={cn(styles.chCard, `c-${color}`)}
                href={docPath(chapter.slug)}
                onMouseEnter={() => grab(i)}
                onFocus={() => grab(i)}
              >
                <span className={styles.chThumb} aria-hidden="true">
                  <Icon strokeWidth={1.7} />
                  <span className={styles.chBadge}>{chapterNo(i)}</span>
                  <span className={styles.chProg}>
                    <i key={i === cur ? run : "rest"} />
                  </span>
                </span>
                <div className={styles.chBody}>
                  <h3 className={styles.chTitle}>{chapter.title}</h3>
                  <p className={styles.chText}>{chapter.description}</p>
                  <span className={styles.chGo}>
                    読む
                    <ArrowRight aria-hidden="true" strokeWidth={2.2} />
                  </span>
                </div>
              </Link>
            </Reveal>
          );
        })}
      </ol>
    </div>
  );
}
