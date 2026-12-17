"use client";

import { ExternalLink } from "lucide-react";
import {
  type ReactNode,
  Suspense,
  use,
  useCallback,
  useRef,
  useState,
} from "react";

import {
  type FixedRoomHistoryEntry,
  type FixedRoomHistoryPage,
  loadFixedRoomHistory,
} from "@/infrastructure/lobby";

import { formatTime, serviceName } from "./lobbyFormat";
import styles from "./FixedRoom.module.css";

/** 一覧の下端がこの距離まで近づいたら、次のページを読み始める（読み終わる前に下端に着かないように）。 */
const PREFETCH_MARGIN_PX = 400;

/** 読み足したページ。`promise` を `use()` で読む（読み直すときは `attempt` を進めて作り直す）。 */
interface MorePage {
  cursor: string;
  attempt: number;
  promise: Promise<FixedRoomHistoryPage | null>;
}

/**
 * 常設ルームの視聴履歴（新しい順）。最初の 100 件は常設ルームの応答に載っていて、一番下までスクロールすると
 * カーソルで次の 100 件を読み足す（backend は 1000 件まで残す）。各行はその話の再生ページを別タブで開く。
 *
 * 最初のページが変わったら（だれかが読み込んだ）、呼ぶ側が `key` を変えて読み足した分を捨てる。
 */
export function WatchHistory({
  code,
  entries,
  nextCursor,
}: {
  code: string;
  entries: FixedRoomHistoryEntry[];
  nextCursor: string | null;
}) {
  const [pages, setPages] = useState<MorePage[]>([]);
  // 読み込み中のカーソルと、読み上げる知らせ（一覧の外の status。行を足すたびに一覧を読ませない）。
  const [loading, setLoading] = useState(0);
  const [notice, setNotice] = useState("");
  // 読み始めたカーソル（同じ続きを 2 回読まない）。取得は setState の更新関数の外で始める
  // （更新関数は純粋でなければならず、StrictMode や描画のやり直しで 2 回呼ばれることがある）。
  const requested = useRef(new Set<string>());

  const fetchPage = useCallback(
    (cursor: string) => {
      const promise = loadFixedRoomHistory(code, cursor);
      setLoading((count) => count + 1);
      setNotice("視聴履歴の続きを読み込んでいます");
      void promise.then((page) => {
        setLoading((count) => count - 1);
        setNotice(
          page
            ? `視聴履歴の続きを ${page.entries.length} 件読み込みました`
            : "視聴履歴の続きを読み込めませんでした",
        );
      });
      return promise;
    },
    [code],
  );

  const loadMore = useCallback(
    (cursor: string) => {
      if (requested.current.has(cursor)) return;
      requested.current.add(cursor);
      const promise = fetchPage(cursor);
      setPages((current) => [...current, { cursor, attempt: 0, promise }]);
    },
    [fetchPage],
  );

  const retry = useCallback(
    (cursor: string) => {
      const promise = fetchPage(cursor);
      setPages((current) =>
        current.map((page) =>
          page.cursor === cursor
            ? { cursor, attempt: page.attempt + 1, promise }
            : page,
        ),
      );
    },
    [fetchPage],
  );

  return (
    <section className={styles.history} aria-labelledby="fixed-history">
      <h2 id="fixed-history" className={styles.historyTitle}>
        視聴履歴
      </h2>
      <ol aria-busy={loading > 0}>
        <HistoryRows entries={entries} />
        {pages.map((page, index) => (
          <Suspense
            key={`${page.cursor}-${page.attempt}`}
            fallback={<HistoryStatus>読み込み中…</HistoryStatus>}
          >
            <HistoryMore
              page={page}
              last={index === pages.length - 1}
              onMore={loadMore}
              onRetry={retry}
            />
          </Suspense>
        ))}
        {pages.length === 0 && nextCursor && (
          <MoreTrigger cursor={nextCursor} onMore={loadMore} />
        )}
      </ol>
      <p className="sr-only" role="status">
        {notice}
      </p>
    </section>
  );
}

function HistoryRows({ entries }: { entries: FixedRoomHistoryEntry[] }) {
  return entries.map((entry) => (
    <li key={`${entry.watched_at}-${JSON.stringify(entry.meta)}`}>
      <span className={styles.historyWhen}>{formatTime(entry.watched_at)}</span>
      <a
        className={styles.historyName}
        href={entry.url}
        target="_blank"
        rel="noopener noreferrer"
      >
        {entry.title || "（題名なし）"}
        <ExternalLink aria-hidden="true" className={styles.historyOpen} />
        <span className="sr-only">（別タブで開く）</span>
      </a>
      <span className={styles.historyService}>
        {serviceName(entry.service)}
      </span>
    </li>
  ));
}

/** 読み足した 1 ページ。最後のページなら、続きがあるときに下端の目印を置く。 */
function HistoryMore({
  page,
  last,
  onMore,
  onRetry,
}: {
  page: MorePage;
  last: boolean;
  onMore: (cursor: string) => void;
  onRetry: (cursor: string) => void;
}) {
  const result = use(page.promise);
  if (result === null) {
    return (
      <HistoryStatus>
        続きを読み込めませんでした。
        <button
          type="button"
          className={styles.historyRetry}
          onClick={() => onRetry(page.cursor)}
        >
          もう一度読み込む
        </button>
      </HistoryStatus>
    );
  }
  return (
    <>
      <HistoryRows entries={result.entries} />
      {last && result.next_cursor && (
        <MoreTrigger cursor={result.next_cursor} onMore={onMore} />
      )}
    </>
  );
}

/** 読み込み中 · 読み込めなかったときの行（読み上げは一覧の外の status が知らせる）。 */
function HistoryStatus({ children }: { children: ReactNode }) {
  return <li className={styles.historyStatus}>{children}</li>;
}

/** 一覧の下端の目印。画面に近づいたら一度だけ `onMore(cursor)` を呼ぶ。 */
function MoreTrigger({
  cursor,
  onMore,
}: {
  cursor: string;
  onMore: (cursor: string) => void;
}) {
  const observe = useCallback(
    (node: HTMLLIElement | null) => {
      if (!node) return;
      const observer = new IntersectionObserver(
        (records) => {
          if (!records.some((record) => record.isIntersecting)) return;
          observer.disconnect();
          onMore(cursor);
        },
        { rootMargin: `0px 0px ${PREFETCH_MARGIN_PX}px 0px` },
      );
      observer.observe(node);
      return () => observer.disconnect();
    },
    [cursor, onMore],
  );
  return <li ref={observe} className={styles.historyMore} aria-hidden="true" />;
}
