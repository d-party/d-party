import { Children, isValidElement } from "react";
import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";

import { cn } from "@d-party/ui";

import { Reveal } from "@/components/motion/Reveal";
import { BgGlow } from "@/components/ui/BgGlow";
import { PageRule } from "@/components/ui/PageHead";
import {
  PHRASED_CLASS,
  phrased,
  phrasedClass,
  phrases,
  type PhrasedText,
} from "@/components/ui/phrases";
import { Prose } from "@/components/ui/Prose";

import {
  chapterNo,
  DOC_CHAPTERS,
  DOCS_PATH,
  type DocSlug,
  docPath,
  findChapter,
} from "./chapters";
import styles from "./DocsArticle.module.css";
import { DocsNav, type DocSectionLink } from "./DocsNav";
import { DocsReader } from "./DocsReader";

/**
 * 利用マニュアルの章のページの外枠（`DocArticle`）と節（`DocSection`）。節の中に書く部品は `./DocsContent`。
 */

/** `DocArticle` の直下に並ぶ `DocSection` から、節の一覧を作る（左の章の一覧に出す）。 */
function sectionsOf(children: React.ReactNode): DocSectionLink[] {
  return Children.toArray(children).flatMap((child) =>
    isValidElement<DocSectionProps>(child) && child.type === DocSection
      ? [{ id: child.props.id, title: child.props.title }]
      : [],
  );
}

/**
 * 章のページの外枠。左に章の一覧（`DocsNav`）、右に章の頭（番号 · タイトル · サムネイル · リード文）·
 * 本文 · 前後の章へのリンク。節（`DocSection`）は直下に置く。
 */
export function DocArticle({
  slug,
  lead,
  children,
}: {
  slug: DocSlug;
  lead: React.ReactNode;
  children: React.ReactNode;
}): React.JSX.Element {
  const chapter = findChapter(slug);
  const { icon: Icon, color } = chapter;
  return (
    <>
      <BgGlow />
      <DocsReader className={cn("wrap", styles.da)}>
        <DocsNav current={chapter.index} sections={sectionsOf(children)} />
        <article className={styles.art}>
          <div className={cn("page-head", styles.head)}>
            <div className={styles.top}>
              <div>
                <p className="kicker enter" style={{ animationDelay: "0.1s" }}>
                  利用マニュアル · {chapter.index + 1} / {DOC_CHAPTERS.length}
                </p>
                <h1
                  className={cn("page-title enter", PHRASED_CLASS)}
                  style={{ animationDelay: "0.18s" }}
                >
                  {phrases(...chapter.titlePhrases)}
                </h1>
              </div>
              <span
                className={cn(styles.thumb, `c-${color}`, "enter")}
                style={{ animationDelay: "0.3s" }}
                aria-hidden="true"
              >
                <Icon strokeWidth={1.7} />
                <span className={styles.badge}>{chapterNo(chapter.index)}</span>
                <span className={styles.prog}>
                  <i data-read="x" />
                </span>
              </span>
            </div>
            <p className="page-lead enter" style={{ animationDelay: "0.28s" }}>
              {lead}
            </p>
            <PageRule />
          </div>
          <Prose className={styles.body} data-read-body="">
            {children}
          </Prose>
          <DocPager index={chapter.index} />
        </article>
      </DocsReader>
    </>
  );
}

function DocPager({ index }: { index: number }): React.JSX.Element {
  const prev = index > 0 ? DOC_CHAPTERS[index - 1] : null;
  const next = index < DOC_CHAPTERS.length - 1 ? DOC_CHAPTERS[index + 1] : null;
  const seg = (
    <span className={styles.pgSeg} aria-hidden="true">
      <i />
    </span>
  );
  return (
    <nav className={styles.pager} aria-label="前後の章">
      <Link
        className={cn(styles.pg, styles.pgPrev)}
        href={prev ? docPath(prev.slug) : DOCS_PATH}
      >
        <span className={styles.pgK}>
          <ChevronLeft aria-hidden="true" />
          {prev ? "前の章" : "目次"}
        </span>
        <span className={styles.pgT}>
          {prev && (
            <span className={cn(styles.pgNo, "num")}>
              {chapterNo(index - 1)}
            </span>
          )}
          <span className={PHRASED_CLASS}>
            {prev ? phrases(...prev.titlePhrases) : "利用マニュアル"}
          </span>
        </span>
        {seg}
      </Link>
      <Link
        className={cn(styles.pg, styles.pgNext)}
        href={next ? docPath(next.slug) : DOCS_PATH}
      >
        <span className={styles.pgK}>
          {next ? "次の章" : "目次へ戻る"}
          <ChevronRight aria-hidden="true" />
        </span>
        <span className={styles.pgT}>
          {next && (
            <span className={cn(styles.pgNo, "num")}>
              {chapterNo(index + 1)}
            </span>
          )}
          <span className={PHRASED_CLASS}>
            {next ? phrases(...next.titlePhrases) : "利用マニュアル"}
          </span>
        </span>
        {seg}
      </Link>
    </nav>
  );
}

type DocSectionProps = {
  id: string;
  /** 長い題は文節に区切った配列で書く（`["招待リンクを", "送る"]`。語の途中で折らない）。 */
  title: PhrasedText;
  children: React.ReactNode;
};

/** 章の中の節。`id` はアンカーになり、左の章の一覧の「この章の節」にも出る。 */
export function DocSection({
  id,
  title,
  children,
}: DocSectionProps): React.JSX.Element {
  return (
    <Reveal
      as="section"
      id={id}
      className={styles.sec}
      aria-labelledby={`${id}-t`}
    >
      <h2 id={`${id}-t`} className={phrasedClass(title)}>
        <a className={styles.ha} href={`#${id}`}>
          {phrased(title)}
        </a>
      </h2>
      {children}
    </Reveal>
  );
}
