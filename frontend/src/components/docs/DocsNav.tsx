import Link from "next/link";
import { BookOpen, ChevronDown, List } from "lucide-react";

import { cn } from "@d-party/ui";

import {
  PHRASED_CLASS,
  phrased,
  phrasedClass,
  phrases,
  type PhrasedText,
} from "@/components/ui/phrases";

import { chapterNo, DOC_CHAPTERS, DOCS_PATH, docPath } from "./chapters";
import styles from "./DocsArticle.module.css";

/** 章の中の節（`DocSection` の `id` と `title`）。 */
export type DocSectionLink = { id: string; title: PhrasedText };

// 読み込みのとき、読み終えた章の線が上から順に伸びる間隔（秒）。
const SEEK_START = 0.35;
const SEEK_STEP = 0.27;

function ChapterList({
  current,
  sections,
}: {
  current: number;
  sections: DocSectionLink[];
}): React.JSX.Element {
  // 再生ヘッドは、読み終えた章の線が伸び切ってから下りる。節はそのあとに順に出る。
  const dropAt = SEEK_START + current * SEEK_STEP - 0.01;
  return (
    <ol className={styles.dnList}>
      <li className={cn(styles.dnI, styles.dnTop)}>
        <Link href={DOCS_PATH}>
          <span className={styles.dnNo}>
            <List aria-hidden="true" />
          </span>
          <span>目次</span>
        </Link>
      </li>
      {DOC_CHAPTERS.map((chapter, i) => {
        const no = (
          <span className={cn(styles.dnNo, "num")}>{chapterNo(i)}</span>
        );
        if (i !== current) {
          return (
            <li
              key={chapter.slug}
              className={cn(styles.dnI, i < current && styles.isDone)}
            >
              <Link href={docPath(chapter.slug)}>
                <span className={styles.dnSeg} aria-hidden="true">
                  <i
                    className={styles.dnFill}
                    style={{ animationDelay: `${SEEK_START + i * SEEK_STEP}s` }}
                  />
                </span>
                {no}
                <span className={PHRASED_CLASS}>
                  {phrases(...chapter.titlePhrases)}
                </span>
              </Link>
            </li>
          );
        }
        return (
          <li key={chapter.slug} className={cn(styles.dnI, styles.isCur)}>
            <span className={styles.dnSeg} aria-hidden="true">
              <i className={styles.dnFill} data-read="y" />
              <b
                className={styles.dnDot}
                data-read-dot=""
                style={{ animationDelay: `${dropAt}s` }}
              />
            </span>
            <Link href={docPath(chapter.slug)} aria-current="page">
              {no}
              <span className={PHRASED_CLASS}>
                {phrases(...chapter.titlePhrases)}
              </span>
            </Link>
            <ol className={styles.dnSub} aria-label="この章の節">
              {sections.map((section, j) => (
                <li
                  key={section.id}
                  style={{ animationDelay: `${dropAt + 0.08 + j * 0.08}s` }}
                >
                  <a href={`#${section.id}`} data-sec={section.id}>
                    {/* a は flex なので、区切りの <wbr> が項目に分かれないよう包む */}
                    <span className={phrasedClass(section.title)}>
                      {phrased(section.title)}
                    </span>
                  </a>
                </li>
              ))}
            </ol>
          </li>
        );
      })}
    </ol>
  );
}

/**
 * 章のページの左の一覧。章を縦の再生バーにする（読み終えた章は赤 · いまの章は読んだ所まで赤が伸び、
 * 白い再生ヘッドが下りる · いま読んでいる節が白くなる。進み具合は `DocsReader` が書く）。
 * 狭い画面では本文の上に畳む（閉じていても、章の数に区切った細い再生バーで位置が分かる）。
 */
export function DocsNav({
  current,
  sections,
}: {
  /** いまの章（`DOC_CHAPTERS` の中の位置）。 */
  current: number;
  sections: DocSectionLink[];
}): React.JSX.Element {
  const chapter = DOC_CHAPTERS[current];
  return (
    <nav className={styles.dn} aria-label="利用マニュアルの目次">
      <details
        className={cn(styles.dnM, "enter")}
        style={{ animationDelay: "0.05s" }}
      >
        <summary>
          <span className={styles.dnMRow}>
            <BookOpen className={styles.dnMBook} aria-hidden="true" />
            <span className={styles.dnMT}>利用マニュアル</span>
            <span className={styles.dnMCur}>
              <span className="num">{chapterNo(current)}</span>
              {chapter.title}
            </span>
            <span className={styles.dnMTg}>
              <span className={styles.tOpen}>目次を開く</span>
              <span className={styles.tClose}>閉じる</span>
              <ChevronDown aria-hidden="true" />
            </span>
          </span>
          <span className={styles.dnMBar} aria-hidden="true">
            {DOC_CHAPTERS.map((c, i) => (
              <i
                key={c.slug}
                className={cn(
                  i < current && styles.isDone,
                  i === current && styles.isCur,
                )}
              >
                {i === current && <b data-read="x" />}
              </i>
            ))}
          </span>
        </summary>
        <ChapterList current={current} sections={sections} />
      </details>

      <div className={styles.dnD} data-nav-scroll="">
        <Link
          className={cn(styles.dnHome, "enter")}
          href={DOCS_PATH}
          style={{ animationDelay: "0.05s" }}
        >
          <BookOpen aria-hidden="true" />
          利用マニュアル
        </Link>
        <div className="enter" style={{ animationDelay: "0.12s" }}>
          <ChapterList current={current} sections={sections} />
        </div>
      </div>
    </nav>
  );
}
