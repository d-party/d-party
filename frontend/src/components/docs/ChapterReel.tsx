"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowRight } from "lucide-react";

import { cn } from "@d-party/ui";

import { pauseWhenOffscreen } from "@/components/motion/offscreen";
import { Reveal } from "@/components/motion/Reveal";
import { PauseIcon, PlayIcon } from "@/components/ui/icons";
import { PHRASED_CLASS, phrases } from "@/components/ui/phrases";

import { chapterNo, DOC_CHAPTERS, docPath } from "./chapters";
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
  // 最後の章の線が伸び切って、頭へ戻るのを待っているか（止めている間は戻さず、動かし直した時に戻す）。
  const atEnd = useRef(false);

  useEffect(() => () => window.clearTimeout(rewind.current), []);

  const seek = (i: number): void => {
    window.clearTimeout(rewind.current);
    atEnd.current = false;
    setCur(i);
    setRun((n) => n + 1);
  };
  const onFillEnd = (i: number): void => {
    if (i !== cur) return;
    if (i < LAST) seek(i + 1);
    else {
      // 最後の章の終わり: 少し止まってから頭へ戻る。
      atEnd.current = true;
      rewind.current = window.setTimeout(() => seek(0), 1600);
    }
  };
  const togglePaused = (): void => {
    window.clearTimeout(rewind.current);
    if (paused && atEnd.current) seek(0);
    setPaused(!paused);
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
          onClick={togglePaused}
        >
          <PauseIcon className={styles.iPause} />
          <PlayIcon className={styles.iPlay} />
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
                <span className={cn(styles.segName, PHRASED_CLASS)}>
                  {phrases(...chapter.titlePhrases)}
                </span>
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
          const { icon: Icon, color } = chapter;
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
                  <h3 className={cn(styles.chTitle, PHRASED_CLASS)}>
                    {phrases(...chapter.titlePhrases)}
                  </h3>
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
