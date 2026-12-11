import { ChevronDown } from "lucide-react";

import { cn } from "@d-party/ui";

import { Reveal } from "@/components/motion/Reveal";
import { phrases } from "@/components/ui/phrases";
import { Prose } from "@/components/ui/Prose";
import { pad2 } from "@/lib/format";

import styles from "./Faq.module.css";

export type FaqEntry = {
  /**
   * 質問。文節に分けて書く（`phrases`。区切りと空白でだけ改行し、`word-break: auto-phrase` を持たない
   * WebKit でも語の途中で折れないように）。
   */
  question: readonly string[];
  /** 文字列は 1 段落になる。段落を分ける · リンクを入れるときは `<p>` で書く。 */
  answer: React.ReactNode;
};

/** 列ごとに、最初の画面に入る枚数。ここまでは読み込みと同時に順に現れる（`.enter`）。 */
const FIRST_SCREEN = 4;

/**
 * 回答の「合掌」（もとの文の絵文字）。サイトでは絵文字を使わないので、線画で描く。
 */
export function PrayIcon(): React.JSX.Element {
  return (
    <svg
      className={styles.emoji}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      role="img"
      aria-label="合掌"
    >
      <path d="M12 4.6v10.2" />
      <path d="M12 4.6c-.5-1.6-2.6-1.6-3 0L7.2 11.4 5.4 14a2 2 0 0 0 .2 2.5l2.2 2.3" />
      <path d="M12 4.6c.5-1.6 2.6-1.6 3 0l1.8 6.8 1.8 2.6a2 2 0 0 1-.2 2.5l-2.2 2.3" />
      <path d="M3.6 17.6l3.2 3.4" />
      <path d="M20.4 17.6l-3.2 3.4" />
    </svg>
  );
}

function FaqItem({
  entry,
  index,
  open,
}: {
  entry: FaqEntry;
  /** 全体での順番（0 始まり）。 */
  index: number;
  open: boolean;
}): React.JSX.Element {
  const no = pad2(index + 1);
  return (
    // details / summary なので、スクリプトが無くても開閉でき、ページ内検索でも開く。
    <details className={styles.qa} id={`q${no}`} open={open}>
      <summary className={styles.s}>
        <span className={styles.no} aria-hidden="true">
          {no}
        </span>
        <span className={styles.q}>{phrases(...entry.question)}</span>
        <span className={styles.ico}>
          <ChevronDown aria-hidden="true" strokeWidth={2.2} />
        </span>
      </summary>
      <div className={styles.a}>
        <Prose className={styles.prose}>
          {typeof entry.answer === "string" ? (
            <p>{entry.answer}</p>
          ) : (
            entry.answer
          )}
        </Prose>
      </div>
    </details>
  );
}

/**
 * 質問と回答。2 列の開閉カード（1020px 以下は 1 列）。左の列から順に読む（左が前半 · 右が後半）。
 * 1 問目だけ最初から開いている。シークバーのような飾りは付けない。
 */
export function Faq({ entries }: { entries: FaqEntry[] }): React.JSX.Element {
  const half = Math.ceil(entries.length / 2);
  const columns = [
    { start: 0, items: entries.slice(0, half), delay: 0.4 },
    { start: half, items: entries.slice(half), delay: 0.44 },
  ];

  return (
    <div className={cn("wrap", styles.cols)}>
      {columns.map(({ start, items, delay }) => (
        <ol key={start} className={styles.list} start={start + 1}>
          {items.map((entry, i) => {
            const item = (
              <FaqItem entry={entry} index={start + i} open={start + i === 0} />
            );
            return i < FIRST_SCREEN ? (
              <li
                key={entry.question.join("")}
                className="enter"
                style={{ animationDelay: `${(delay + i * 0.07).toFixed(2)}s` }}
              >
                {item}
              </li>
            ) : (
              <Reveal as="li" key={entry.question.join("")}>
                {item}
              </Reveal>
            );
          })}
        </ol>
      ))}
    </div>
  );
}
