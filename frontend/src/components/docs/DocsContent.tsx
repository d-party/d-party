import { Children, isValidElement } from "react";
import Image from "next/image";
import Link from "next/link";
import { ChevronLeft, ChevronRight, type LucideIcon } from "lucide-react";

import { cn } from "@d-party/ui";

import { Reveal } from "@/components/motion/Reveal";
import { BgGlow } from "@/components/ui/BgGlow";
import { Prose } from "@/components/ui/Prose";

import { CHAPTER_ART, chapterNo } from "./chapterArt";
import {
  DOC_CHAPTERS,
  DOCS_PATH,
  type DocSlug,
  docPath,
  findChapter,
} from "./chapters";
import styles from "./DocsArticle.module.css";
import { DocsNav, type DocSectionLink } from "./DocsNav";
import { DocsReader } from "./DocsReader";
import { DOC_IMAGES, type DocImageName } from "./images";

/**
 * 利用マニュアルの本文の部品。章のページは `DocArticle` の中に `DocSection` を並べ、節の中は素の要素
 * （`p` · `ul` · `strong` · `code`。形は `globals.css` の `.prose`）とここの部品で書く。
 * 注記は `@/components/ui/Callout`。見た目は `DocsArticle.module.css`。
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
  const { icon: Icon, color } = CHAPTER_ART[slug];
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
                  className="page-title enter"
                  style={{ animationDelay: "0.18s" }}
                >
                  {chapter.title}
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
            <div
              className="page-rule enter-fade"
              aria-hidden="true"
              style={{ animationDelay: "0.4s" }}
            >
              <i />
            </div>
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
          {prev ? prev.title : "利用マニュアル"}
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
          {next ? next.title : "利用マニュアル"}
        </span>
        {seg}
      </Link>
    </nav>
  );
}

type DocSectionProps = {
  id: string;
  title: string;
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
      <h2 id={`${id}-t`}>
        <a className={styles.ha} href={`#${id}`}>
          {title}
        </a>
      </h2>
      {children}
    </Reveal>
  );
}

export function DocSubheading({
  children,
}: {
  children: React.ReactNode;
}): React.JSX.Element {
  return <h3>{children}</h3>;
}

/** 章の中の節へ飛ぶリンクの一覧（「困ったときは」の頭）。 */
export function DocJumpList({
  label,
  items,
}: {
  label: string;
  items: readonly DocSectionLink[];
}): React.JSX.Element {
  return (
    <nav aria-label={label} className={styles.jump}>
      <ul>
        {items.map((item) => (
          <li key={item.id}>
            <a href={`#${item.id}`}>{item.title}</a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/**
 * スクリーンショット（`images.ts` の実物の画像）。`maxWidth`（CSS px）を指定すると、ポップアップや
 * サイドバーのような縦長の画像を拡大しすぎない。押すと原寸の画像を新しいタブで開く。
 */
export function DocFigure({
  name,
  alt,
  caption,
  maxWidth,
  preload = false,
  hero = false,
  sizes,
}: {
  name: DocImageName;
  alt: string;
  caption?: React.ReactNode;
  maxWidth?: number;
  /** ページの先頭の画像（LCP）だけ true にする。 */
  preload?: boolean;
  /** 目次のページの頭の図（少し傾けて置く）。 */
  hero?: boolean;
  /** 本文の幅（760px）と違う幅で出すときの `sizes`。 */
  sizes?: string;
}): React.JSX.Element {
  const image = DOC_IMAGES[name];
  // 帯のように低い画像は、角を小さく丸める。
  const slim = image.height / image.width < 0.2;
  return (
    <figure
      className={cn(styles.fig, hero && styles.hero)}
      style={maxWidth ? { maxWidth } : undefined}
    >
      {/* 狭い画面では文字が読みにくいので、押すと原寸の画像を開けるようにする。 */}
      <a
        className={cn(styles.shot, slim && styles.shotSlim)}
        href={image.src}
        target="_blank"
        rel="noreferrer noopener"
        title="画像を原寸で開く"
      >
        <span className="sr-only">（原寸の画像を新しいタブで開く）</span>
        <Image
          src={image.src}
          width={image.width}
          height={image.height}
          alt={alt}
          preload={preload}
          sizes={
            sizes ??
            (maxWidth ? `${maxWidth}px` : "(min-width: 800px) 760px, 100vw")
          }
        />
      </a>
      {caption ? (
        <figcaption className={styles.figCap}>{caption}</figcaption>
      ) : null}
    </figure>
  );
}

/** 縦長の画像を横に並べる（狭い画面では縦に積む）。 */
export function DocFigureRow({
  children,
}: {
  children: React.ReactNode;
}): React.JSX.Element {
  return <div className={styles.figRow}>{children}</div>;
}

/** 番号つきの手順。 */
export function Steps({
  children,
}: {
  children: React.ReactNode;
}): React.JSX.Element {
  return <ol className={styles.steps}>{children}</ol>;
}

export function Step({
  title,
  children,
}: {
  title: React.ReactNode;
  children?: React.ReactNode;
}): React.JSX.Element {
  return (
    <li>
      <p className={styles.stepT}>{title}</p>
      {children}
    </li>
  );
}

/** 画面に出る文言・ボタン名。 */
export function Ui({
  children,
}: {
  children: React.ReactNode;
}): React.JSX.Element {
  return <span className="ui">{children}</span>;
}

/** アイコンだけのボタン（文字の無い画面の部品）。`label` は読み上げ用の名前。 */
export function UiIcon({
  icon: Icon,
  label,
}: {
  icon: LucideIcon;
  label: string;
}): React.JSX.Element {
  return (
    <span className={cn("ui", styles.uiIco)} role="img" aria-label={label}>
      <Icon aria-hidden="true" />
    </span>
  );
}

/** 文の中のアイコン（通知の文に入る絵文字の代わりなど）。`label` は読み上げ用の名前。 */
export function InlineIcon({
  icon: Icon,
  label,
}: {
  icon: LucideIcon;
  label: string;
}): React.JSX.Element {
  return (
    <span className={styles.inIco} role="img" aria-label={label}>
      <Icon aria-hidden="true" />
    </span>
  );
}

/** 色の付いた丸（接続状態のバッジなど）。`DefinitionList` の `icon` に渡す。 */
export function Dot({ color }: { color: string }): React.JSX.Element {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="6" fill={color} />
    </svg>
  );
}

export function Kbd({
  children,
}: {
  children: React.ReactNode;
}): React.JSX.Element {
  return <kbd className={styles.kbd}>{children}</kbd>;
}

/** 文の中のリンク。外のサイトは新しいタブで開く。色と下線は、置かれた所（`.prose` など）が決める。 */
export function DocLink({
  href,
  children,
}: {
  href: string;
  children: React.ReactNode;
}): React.JSX.Element {
  if (href.startsWith("http")) {
    return (
      <a href={href} target="_blank" rel="noreferrer noopener">
        {children}
      </a>
    );
  }
  if (href.startsWith("#")) return <a href={href}>{children}</a>;
  return <Link href={href}>{children}</Link>;
}

/**
 * 説明つきの項目の一覧（設定項目・状態など）。`icon` は用語の左のアイコン（lucide-react か SVG。
 * 画面の記号を示すときと、飾りのとき。`aria-hidden` を付ける）。色を変えるときは `style` で渡す。
 */
export function DefinitionList({
  items,
}: {
  items: {
    term: React.ReactNode;
    description: React.ReactNode;
    icon?: React.ReactNode;
  }[];
}): React.JSX.Element {
  return (
    <dl className={styles.dl}>
      {items.map((item, i) => (
        <div key={i}>
          <dt>
            {item.icon}
            <span>{item.term}</span>
          </dt>
          <dd>{item.description}</dd>
        </div>
      ))}
    </dl>
  );
}
