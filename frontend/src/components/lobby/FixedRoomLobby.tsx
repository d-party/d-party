"use client";

import { Download, Play, RotateCw } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { use, useEffect, useMemo, useRef, useState } from "react";

import { RoomIcon } from "@d-party/ui/room-icons";

import { Loader } from "@/components/ui/Loader";
import { phrases } from "@/components/ui/phrases";
import {
  type FixedRoomDetail,
  type FixedRoomLoad,
  type Room,
  loadFixedRoom,
  resumeFixedRoom,
} from "@/infrastructure/lobby";
import {
  CHROME_WEBSTORE_URL,
  D_ANIME_STORE_URL,
  DMM_TV_URL,
  LOBBY_SERVICE_NAME,
  type LobbyService,
} from "@/lib/links";

import { ExtensionField, readExtensionField } from "./extension";
import { LobbyNotice, LobbyStage, ROOM_NOT_FOUND } from "./LobbyNotice";
import { LobbyView } from "./LobbyView";
import styles from "./FixedRoom.module.css";

/** 待っている間に、常設ルームの状態を読み直す間隔（前の読み込みが返ってから数える）。 */
const POLL_INTERVAL_MS = 3000;
/** 読み直しを待つ上限。応答の無い backend で、読み直しを止めない。 */
const POLL_TIMEOUT_MS = 5000;
/**
 * この回数読んでも拡張機能の目印（`data-extension-version`）が無ければ、拡張機能が無い（か、
 * `/room` で動かない古い版）と見なして案内を出す。待つのはやめない。
 */
const EXTENSION_MISSING_POLLS = 4;
/** 履歴を出す数（新しい方から）。 */
const HISTORY_SHOWN = 10;

const TIME_FORMAT = new Intl.DateTimeFormat("ja-JP", {
  // サーバーとブラウザで同じ文字にする（hydrate で食い違わないように）。
  timeZone: "Asia/Tokyo",
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

function formatTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : TIME_FORMAT.format(date);
}

/** 再生位置（秒）を `12:34` · `1:02:03` に。 */
function formatPosition(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

/** サービスの名前。知らないサービス（backend が先に増えた）は、届いた値のまま出す。 */
function serviceName(service: LobbyService): string {
  return LOBBY_SERVICE_NAME[service] ?? service;
}

/** 続いている集まり（`live` のとき、状態と一緒に届く）。無ければ null。 */
function sessionOf(load: FixedRoomLoad): Room | null {
  return load.status === "found" && load.room.state === "live"
    ? load.room.room
    : null;
}

/**
 * 常設ルームのロビー（`/room?code=<12 文字>`）。
 *
 * - 集まりが続いていれば（`live`）、ふつうのロビー（`LobbyView`）に任せる（拡張機能を確かめて
 *   再生ページへ移る）。集まりのルームは状態と一緒に届いているので、引き直さずに渡す。拡張機能との
 *   契約の要素は、ここで描いたものを使い続ける。
 * - 誰もいなければ（`idle`）、前回の続き（しおり）と「続きから見る」を出す。押すとしおりから集まりを
 *   始め、`LobbyView` に任せる。
 * - 何も読み込まれていなければ（`empty`）、読み込み方を出して待つ。誰かが読み込んだら（3 秒ごとに
 *   読み直す）、そのまま再生ページへ移る。
 */
export function FixedRoomLobby({
  code,
  initial,
}: {
  code: string;
  /** サーバーで始めた最初の読み込み。 */
  initial: Promise<FixedRoomLoad>;
}): React.JSX.Element {
  const first = use(initial);
  const searchParams = useSearchParams();
  const fieldRef = useRef<HTMLDivElement>(null);
  const [load, setLoad] = useState(first);
  // 続いている集まり。入る先が決まったら、もう読み直さない。
  const [session, setSession] = useState(() => sessionOf(first));
  const [extensionMissing, setExtensionMissing] = useState(false);
  const pollsRef = useRef(0);
  const missing = load.status === "missing";
  const live = session !== null;
  // 描くたびに作り直さない（`LobbyView` はリンクが変わるとルームを引き直す）。
  const link = useMemo(() => ({ code }), [code]);

  useEffect(() => {
    if (live || missing) return;
    let stopped = false;
    let timer = 0;
    // 前の読み込みが返ってから、次を予約する（遅い backend で読み込みを重ねない · 古い応答で
    // 新しい状態を上書きしない）。
    const schedule = (): void => {
      timer = window.setTimeout(() => void tick(), POLL_INTERVAL_MS);
    };
    const tick = async (): Promise<void> => {
      pollsRef.current += 1;
      if (
        pollsRef.current >= EXTENSION_MISSING_POLLS &&
        !readExtensionField(fieldRef.current).version
      ) {
        setExtensionMissing(true);
      }
      // 裏のタブでは読み直さない（戻ってきたら、次の周で読む）。
      if (!document.hidden) {
        const next = await loadFixedRoom(code, {
          signal: AbortSignal.timeout(POLL_TIMEOUT_MS),
        });
        if (stopped) return;
        // 読めなかったら、前の状態のまま次の周を待つ。
        if (next.status !== "error") {
          setLoad(next);
          // 入る先がもう決まっていれば（行き違いで「続きから見る」が先に返った）、古い応答で消さない。
          setSession((current) => current ?? sessionOf(next));
        }
      }
      schedule();
    };
    schedule();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [code, live, missing]);

  // タイマー画面は、続いている集まりのものだけ（ふつうのロビーと同じ形で出す）。待っている間に
  // 集まりが始まったら、そのルームを渡す（作り直さない。拡張機能が書いた目印を消さないため）。
  if (searchParams.get("timer") === "true") {
    return <LobbyView link={link} initialRoom={session ?? undefined} />;
  }

  let body: React.ReactNode;
  if (session) {
    body = <LobbyView link={link} fieldRef={fieldRef} initialRoom={session} />;
  } else if (load.status === "missing") {
    body = <LobbyNotice {...ROOM_NOT_FOUND} />;
  } else if (load.status === "error") {
    body = (
      <LobbyNotice
        state="notfound"
        title={phrases("常設ルームの", "状態を", "取得できませんでした")}
        text={phrases("時間を", "おいて", "もう一度", "開いてください。")}
        actions={
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="btn btn-pri"
          >
            <RotateCw aria-hidden="true" strokeWidth={2.2} />
            もう一度開く
          </button>
        }
      />
    );
  } else {
    body = (
      <Waiting
        room={load.room}
        extensionMissing={extensionMissing}
        onResumed={setSession}
      />
    );
  }

  return (
    <LobbyStage>
      <ExtensionField ref={fieldRef} />
      {body}
    </LobbyStage>
  );
}

function Waiting({
  room,
  extensionMissing,
  onResumed,
}: {
  room: FixedRoomDetail;
  extensionMissing: boolean;
  /** 「続きから見る」で始めた（か、もう続いていた）集まり。 */
  onResumed: (session: Room) => void;
}): React.JSX.Element {
  const [resume, setResume] = useState<"ready" | "busy" | "failed">("ready");
  // しおり。あれば「誰もいない（続きから始められる）」、無ければ「何も読み込まれていない」。
  const bookmark = room.state === "empty" ? null : room.bookmark;

  const start = async (): Promise<void> => {
    if (resume === "busy") return;
    setResume("busy");
    const started = await resumeFixedRoom(room.code);
    if (started) onResumed(started);
    else setResume("failed");
  };

  return (
    <div className={styles.card}>
      <div className={styles.title}>
        <span className={styles.icon} aria-hidden="true">
          <RoomIcon iconKey={room.icon} />
        </span>
        <div className={styles.titleText}>
          <p className={styles.kicker}>常設ルーム</p>
          <h1 className={styles.name}>{room.name}</h1>
        </div>
      </div>
      <p className={styles.pill} data-state={bookmark ? "idle" : "empty"}>
        <span className={styles.dot} aria-hidden="true" />
        {bookmark ? "いまは誰もいません" : "何も再生していません"}
      </p>

      {bookmark ? (
        <>
          <div className={styles.mark}>
            <span className={styles.markLabel}>前回の続き</span>
            <span className={styles.markTitle}>
              {bookmark.title || "（題名なし）"}
            </span>
            <span className={styles.markMeta}>
              <span className="num">{formatPosition(bookmark.position)}</span>{" "}
              から · {serviceName(bookmark.service)} ·{" "}
              {formatTime(bookmark.bookmarked_at)}
            </span>
          </div>
          <div className={`btn-row ${styles.actions}`}>
            <button
              type="button"
              className="btn btn-pri"
              disabled={resume === "busy"}
              aria-busy={resume === "busy"}
              onClick={() => void start()}
            >
              {resume === "busy" ? (
                <Loader size="sm" />
              ) : (
                <Play aria-hidden="true" strokeWidth={2.2} />
              )}
              続きから見る
            </button>
          </div>
          {resume === "failed" && (
            <p className={styles.error} role="alert">
              始められませんでした。時間をおいてもう一度お試しください。
            </p>
          )}
          <p className={styles.fine}>
            別の作品を見るときは、その話のページのサイドバーで「常設ルームに読み込む」を押します。だれかが先に始めたら、このページは自動で移ります。
          </p>
        </>
      ) : (
        <>
          <p className={styles.text}>
            まだ作品が読み込まれていません。だれかが読み込むと、このページは自動で再生ページへ移ります。
          </p>
          <ol className={styles.steps}>
            <li>
              <span className="num">1</span>見たい話を、d-party
              のアイコンから開く
            </li>
            <li>
              <span className="num">2</span>
              サイドバーの「常設ルームに読み込む」を押す
            </li>
            <li>
              <span className="num">3</span>「{room.name}」を選んで読み込む
            </li>
          </ol>
          <div className={`btn-row ${styles.actions}`}>
            <a
              href={D_ANIME_STORE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-sec"
            >
              dアニメストアで選ぶ
            </a>
            <a
              href={DMM_TV_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-sec"
            >
              DMM TV で選ぶ
            </a>
          </div>
          <p className={styles.fine}>このまま開いておけば、待てます。</p>
        </>
      )}

      {extensionMissing && (
        <div className={styles.callout} role="status">
          <p>
            このブラウザで d-party
            拡張機能が見つかりません（入っていても古い版かもしれません）。参加するには最新版が必要です。
          </p>
          <a href={CHROME_WEBSTORE_URL} className="btn btn-sec btn-sm">
            <Download aria-hidden="true" strokeWidth={2.2} />
            拡張機能を入手する
          </a>
        </div>
      )}

      {room.history.length > 0 && (
        <section className={styles.history} aria-labelledby="fixed-history">
          <h2 id="fixed-history" className={styles.historyTitle}>
            これまでに見た話
          </h2>
          <ol>
            {room.history.slice(0, HISTORY_SHOWN).map((entry) => (
              <li key={`${entry.watched_at}-${JSON.stringify(entry.meta)}`}>
                <span className={styles.historyWhen}>
                  {formatTime(entry.watched_at)}
                </span>
                <span className={styles.historyName}>
                  {entry.title || "（題名なし）"}
                </span>
                <span className={styles.historyService}>
                  {serviceName(entry.service)}
                </span>
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}
