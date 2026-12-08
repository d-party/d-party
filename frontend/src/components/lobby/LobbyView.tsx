"use client";

import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { AnimatePresence, motion } from "framer-motion";
import {
  BookOpen,
  Clock,
  Download,
  PictureInPicture2,
  RotateCw,
} from "lucide-react";

import { docPath } from "@/components/docs/chapters";
import { openTimerPopup } from "@/components/timer/openTimerPopup";
import { TimerView } from "@/components/timer/TimerView";
import { type Room, resolveRoom } from "@/infrastructure/lobby";
import {
  CHROME_WEBSTORE_URL,
  LOBBY_HAS_TIMER,
  LOBBY_SERVICE_NAME,
  type RoomLink,
  legacyProbePath,
  lobbyPath,
  timerPath,
} from "@/lib/links";

import {
  ExtensionField,
  MIN_EXTENSION_VERSION,
  readExtensionField,
} from "./extension";
import {
  LobbyNotice,
  LobbySpinner,
  PRIMARY_ACTION,
  SECONDARY_ACTION,
} from "./LobbyNotice";

export { LobbySpinner } from "./LobbyNotice";

const POLL_INTERVAL_MS = 1000;
const MAX_POLLS = 30;
// 対応した版の拡張機能なら、この回数のうちに `data-extension-version` を書く（判定より先に
// すぐ書く）。書かれなければ、古い版が入っているかを、古い版も動くパスで確かめる。
const LEGACY_PROBE_POLLS = 4;
const NOTICE_FADE_MS = 2000;

/**
 * What `.chrome_extension_field` said: "true" / "false" / "disabled" / nothing for 30s.
 * `disabled` は、拡張機能の設定でこのサービスをオフにしている。
 * `unmarked` は、コードで開くロビー（`/room`）に目印が書かれなかった。このパスに対応する前の版か
 * 未インストールなので、id で開くロビーへ移って確かめる。
 */
type Extension =
  | "pending"
  | "supported"
  | "outdated"
  | "disabled"
  | "missing"
  | "unmarked";

type RoomState =
  | { status: "loading" }
  | { status: "found"; room: Room }
  | { status: "missing" };

const LOADER_TEXT: Record<Extension, string> = {
  pending: "ルームに接続しています",
  unmarked: "ルームに接続しています",
  // ルーム情報の到着を待っている間だけ出る。届いていればすぐ移動する。
  supported: "ルーム情報を取得しています",
  outdated: "拡張機能のバージョンが対応していません",
  disabled: "d-party の設定で無効になっています",
  missing: "拡張機能がインストールされていません",
};

export interface LobbyViewProps {
  /**
   * どの URL で開いたロビーか（`lib/links.ts` の `RoomLink`）。ルームの引き方と、古い版の
   * 拡張機能の確かめ方が変わる。ページ（server component）からは関数を渡せないので、値で受ける。
   */
  link: RoomLink;
}

/**
 * The extension's `content-version` writes into `.chrome_extension_field`
 * (`components/lobby/extension.tsx`); we poll it every second.
 *   - "true"  → redirect to the service's player
 *   - "false" → offer the timer (if the service has one) or an update
 *   - "disabled" → the extension's settings turn this service off; ask to enable it
 *   - nothing for 30s → offer the timer (if any) or an install
 * No version mark after a few seconds means the extension may be older than this path:
 *   - opened by code (`/room`): move to the lobby opened by id, where every version runs
 *   - opened by id, for a service that needs a newer extension (`MIN_EXTENSION_VERSION`):
 *     move to the legacy probe, which tells an old version from none
 * `?timer=true` shows the timer instead (only for a service that has one).
 */
export function LobbyView({ link }: LobbyViewProps): React.JSX.Element {
  const searchParams = useSearchParams();
  const wantsTimer = searchParams.get("timer") === "true";
  const isPopup = searchParams.get("popup") === "1";
  // 確認ページから、対応した版が入っていると分かって戻ってきた。もう確認ページへは送らない。
  const probed = searchParams.get("probed") === "1";

  const [room, setRoom] = useState<RoomState>({ status: "loading" });
  const [extension, setExtension] = useState<Extension>("pending");
  // 判定の文言をしばらく見せてから選択肢に切り替える。
  const [noticeShown, setNoticeShown] = useState(false);

  const fieldRef = useRef<HTMLDivElement>(null);
  // 目印と判定を読んだ回数。コードで開くロビーではルームが届くと下の effect が組み直されるので、
  // そこで数え直さないよう ref に持つ。
  const pollsRef = useRef(0);
  const byCode = "code" in link;
  const found = room.status === "found" ? room.room : null;
  // id で開くロビーはパスでサービスと id が決まる。コードで開くロビーは、ルームが届くまで分からない。
  const service = byCode ? (found?.service ?? null) : link.service;
  const roomId = byCode ? (found?.room_id ?? null) : link.roomId;
  const timer = service !== null && LOBBY_HAS_TIMER[service];
  const isTimer = wantsTimer && timer;
  // タイマーを持つサービスかどうかが、まだ分からない。
  const timerUndecided = wantsTimer && service === null;
  const minVersion = service ? MIN_EXTENSION_VERSION[service] : undefined;
  const serviceName = service
    ? LOBBY_SERVICE_NAME[service]
    : "この動画配信サービス";

  useEffect(() => {
    let cancelled = false;
    void resolveRoom(link).then((resolved) => {
      if (cancelled) return;
      setRoom(
        resolved ? { status: "found", room: resolved } : { status: "missing" },
      );
    });
    return () => {
      cancelled = true;
    };
  }, [link]);

  // ルームが無ければ拡張機能を待たない（確認ページへも送らない）。
  const roomMissing = room.status === "missing";

  useEffect(() => {
    if (isTimer || timerUndecided || roomMissing) return;

    const interval = window.setInterval(() => {
      pollsRef.current += 1;
      const polls = pollsRef.current;
      const { verdict, version } = readExtensionField(fieldRef.current);
      if (verdict === "true") setExtension("supported");
      else if (verdict === "false") setExtension("outdated");
      else if (verdict === "disabled") setExtension("disabled");
      else if (!version && polls >= LEGACY_PROBE_POLLS && byCode) {
        // このパスに対応する前の版は、ここでは動かない（manifest の対象外）。
        setExtension("unmarked");
      } else if (
        !version &&
        polls >= LEGACY_PROBE_POLLS &&
        minVersion &&
        !probed &&
        roomId &&
        service
      ) {
        // 古い版はこのパスでは動かない（manifest の対象外）。
        window.location.replace(legacyProbePath(roomId, service));
      } else if (polls >= MAX_POLLS) setExtension("missing");
      else return;
      window.clearInterval(interval);
    }, POLL_INTERVAL_MS);

    return () => window.clearInterval(interval);
  }, [
    isTimer,
    timerUndecided,
    roomMissing,
    byCode,
    minVersion,
    probed,
    roomId,
    service,
  ]);

  // id で開くロビーは、どの版の拡張機能でも動く。未インストールかどうかもそこで確かめる。
  const legacyUrl =
    !isTimer && extension === "unmarked" && found
      ? lobbyPath(found.room_id, found.service)
      : null;

  useEffect(() => {
    if (legacyUrl) window.location.replace(legacyUrl);
  }, [legacyUrl]);

  const redirectUrl =
    !isTimer && extension === "supported" && found ? found.redirect_url : null;

  useEffect(() => {
    if (redirectUrl) window.location.href = redirectUrl;
  }, [redirectUrl]);

  const unusable = extension === "outdated" || extension === "missing";

  useEffect(() => {
    if (!unusable) return;
    const timer = window.setTimeout(() => setNoticeShown(true), NOTICE_FADE_MS);
    return () => window.clearTimeout(timer);
  }, [unusable]);

  if (isTimer && roomId) {
    // タイマーはルームの有無を spectate で判定する。
    return (
      <TimerView
        roomId={roomId}
        link={link}
        initialTitle={found?.title ?? ""}
        popup={isPopup}
      />
    );
  }

  const phase =
    room.status === "missing"
      ? "not-found"
      : extension === "disabled"
        ? "disabled"
        : // コードで開くロビーは、ルームが届くまでサービス（タイマーの有無）が分からない。
          unusable && noticeShown && room.status === "found"
          ? "choose"
          : "checking";

  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center gap-6 px-4 text-center">
      <ExtensionField ref={fieldRef} />

      <AnimatePresence mode="wait">
        {phase === "checking" ? (
          <motion.div
            key="checking"
            initial={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.5 }}
            className="flex flex-col items-center gap-4"
          >
            <LobbySpinner />
            <p className="text-lg text-muted-foreground">
              {redirectUrl ? LOADER_TEXT.pending : LOADER_TEXT[extension]}
            </p>
          </motion.div>
        ) : phase === "not-found" ? (
          <motion.div
            key="not-found"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
          >
            <LobbyNotice title="ルームが見つかりませんでした">
              リンクが正しいか、ルームがまだ有効かをご確認ください。
            </LobbyNotice>
          </motion.div>
        ) : phase === "disabled" ? (
          <motion.div
            key="disabled"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
          >
            <LobbyNotice
              title={`d-party の設定で ${serviceName} での利用は無効になっています`}
              actions={
                <>
                  <button
                    type="button"
                    onClick={() => window.location.reload()}
                    className={PRIMARY_ACTION}
                  >
                    <RotateCw className="size-4" aria-hidden />
                    もう一度開く
                  </button>
                  <a
                    href={`${docPath("settings")}#enable`}
                    className={SECONDARY_ACTION}
                  >
                    <BookOpen className="size-4" aria-hidden />
                    設定のしかた
                  </a>
                </>
              }
            >
              <p>有効にしてから、もう一度このリンクを開いてください。</p>
              <p className="mt-1 text-sm">
                ツールバーの d-party のアイコンから設定を開き、「d-party
                の有効化」の「{serviceName} で有効にする」をオンにします。
              </p>
            </LobbyNotice>
          </motion.div>
        ) : (
          <motion.div
            key="choose"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.5 }}
          >
            <LobbyNotice
              title={
                extension === "outdated"
                  ? "拡張機能が最新ではありません"
                  : "拡張機能が見つかりませんでした"
              }
              actions={
                <>
                  {timer && (
                    <>
                      <a href={timerPath(link)} className={PRIMARY_ACTION}>
                        <Clock className="size-4" aria-hidden /> タイマーを見る
                      </a>
                      <button
                        type="button"
                        onClick={() => openTimerPopup(link)}
                        className={SECONDARY_ACTION}
                      >
                        <PictureInPicture2 className="size-4" aria-hidden />
                        ポップアップで開く
                      </button>
                    </>
                  )}
                  <a
                    href={CHROME_WEBSTORE_URL}
                    // タイマーが無ければ、これが唯一の選択肢になる。
                    className={timer ? SECONDARY_ACTION : PRIMARY_ACTION}
                  >
                    <Download className="size-4" aria-hidden />
                    {extension === "outdated"
                      ? "アップデートする"
                      : "インストールする"}
                  </a>
                </>
              }
            >
              {timer
                ? "拡張機能なしでも、タイマーで再生状況を見られます。"
                : `${serviceName} で同時視聴するには d-party 拡張機能が必要です。`}
            </LobbyNotice>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
