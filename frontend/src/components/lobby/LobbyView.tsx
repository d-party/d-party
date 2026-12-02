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
import { resolveLobby } from "@/infrastructure/lobby";
import {
  CHROME_WEBSTORE_URL,
  LOBBY_SERVICE_NAME,
  type LobbyService,
  legacyProbePath,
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
// すぐ書く）。書かれなければ、古い版が入っているかを確認ページで確かめる。
const LEGACY_PROBE_POLLS = 4;
const NOTICE_FADE_MS = 2000;

/**
 * What `.chrome_extension_field` said: "true" / "false" / "disabled" / nothing for 30s.
 * `disabled` は、拡張機能の設定でこのサービスをオフにしている。
 */
type Extension = "pending" | "supported" | "outdated" | "disabled" | "missing";

type Room =
  | { status: "loading" }
  | { status: "found"; redirectUrl: string; title: string }
  | { status: "missing" };

const LOADER_TEXT: Record<Extension, string> = {
  pending: "ルームに接続しています",
  // ルーム情報の到着を待っている間だけ出る。届いていればすぐ移動する。
  supported: "ルーム情報を取得しています",
  outdated: "拡張機能のバージョンが対応していません",
  disabled: "d-party の設定で無効になっています",
  missing: "拡張機能がインストールされていません",
};

export interface LobbyViewProps {
  roomId: string;
  /**
   * どのサービスのロビーか。`room_id` の解決先（`GET /api/v1/<service>/lobby/{room_id}`）を
   * 決める。ページ（server component）からは関数を渡せないので、解決関数ではなくキーで受ける。
   */
  service: LobbyService;
  /**
   * タイマー画面（`?timer=true`）を持つか。持たないサービスでは `?timer=true` を無視し、
   * 拡張機能が無いときの選択肢もインストール / アップデートだけにする。
   */
  timer: boolean;
}

/**
 * The extension's `content-version` writes into `.chrome_extension_field`
 * (`components/lobby/extension.tsx`); we poll it every second.
 *   - "true"  → redirect to the service's player
 *   - "false" → offer the timer (if the service has one) or an update
 *   - "disabled" → the extension's settings turn this service off; ask to enable it
 *   - nothing for 30s → offer the timer (if any) or an install
 * For a service that needs a newer extension (`MIN_EXTENSION_VERSION`), no version mark after a
 * few seconds sends the page to the legacy probe, which tells an old version from none.
 * `?timer=true` shows the timer instead (only when `timer` is set).
 */
export function LobbyView({
  roomId,
  service,
  timer,
}: LobbyViewProps): React.JSX.Element {
  const searchParams = useSearchParams();
  const isTimer = timer && searchParams.get("timer") === "true";
  const isPopup = searchParams.get("popup") === "1";
  // 確認ページから、対応した版が入っていると分かって戻ってきた。もう確認ページへは送らない。
  const probed = searchParams.get("probed") === "1";

  const [room, setRoom] = useState<Room>({ status: "loading" });
  const [extension, setExtension] = useState<Extension>("pending");
  // 判定の文言をしばらく見せてから選択肢に切り替える。
  const [noticeShown, setNoticeShown] = useState(false);

  const fieldRef = useRef<HTMLDivElement>(null);
  const minVersion = MIN_EXTENSION_VERSION[service];
  const serviceName = LOBBY_SERVICE_NAME[service];

  useEffect(() => {
    let cancelled = false;
    resolveLobby(service, roomId)
      .then((res): Room =>
        res.status === 200
          ? {
              status: "found",
              redirectUrl: res.data.redirect_url,
              title: res.data.title,
            }
          : { status: "missing" },
      )
      .catch((): Room => ({ status: "missing" }))
      .then((next) => {
        if (!cancelled) setRoom(next);
      });
    return () => {
      cancelled = true;
    };
  }, [service, roomId]);

  // ルームが無ければ拡張機能を待たない（確認ページへも送らない）。
  const roomMissing = room.status === "missing";

  useEffect(() => {
    if (isTimer || roomMissing) return;

    let polls = 0;
    const interval = window.setInterval(() => {
      polls += 1;
      const { verdict, version } = readExtensionField(fieldRef.current);
      if (verdict === "true") setExtension("supported");
      else if (verdict === "false") setExtension("outdated");
      else if (verdict === "disabled") setExtension("disabled");
      else if (
        minVersion &&
        !version &&
        !probed &&
        polls >= LEGACY_PROBE_POLLS
      ) {
        // このサービスに対応する前の版は、このロビーのパスでは何も書かない（manifest の対象外）。
        // 未インストールと区別するため、古い版も動く確認ページへ移る。
        window.location.replace(legacyProbePath(roomId, service));
      } else if (polls >= MAX_POLLS) setExtension("missing");
      else return;
      window.clearInterval(interval);
    }, POLL_INTERVAL_MS);

    return () => window.clearInterval(interval);
  }, [isTimer, roomMissing, minVersion, probed, roomId, service]);

  const redirectUrl =
    !isTimer && extension === "supported" && room.status === "found"
      ? room.redirectUrl
      : null;

  useEffect(() => {
    if (redirectUrl) window.location.href = redirectUrl;
  }, [redirectUrl]);

  const unusable = extension === "outdated" || extension === "missing";

  useEffect(() => {
    if (!unusable) return;
    const timer = window.setTimeout(() => setNoticeShown(true), NOTICE_FADE_MS);
    return () => window.clearTimeout(timer);
  }, [unusable]);

  if (isTimer) {
    // タイマーはルームの有無を spectate で判定する。
    return (
      <TimerView
        roomId={roomId}
        initialTitle={room.status === "found" ? room.title : ""}
        popup={isPopup}
      />
    );
  }

  const phase =
    room.status === "missing"
      ? "not-found"
      : extension === "disabled"
        ? "disabled"
        : unusable && noticeShown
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
                      <a href={timerPath(roomId)} className={PRIMARY_ACTION}>
                        <Clock className="size-4" aria-hidden /> タイマーを見る
                      </a>
                      <button
                        type="button"
                        onClick={() => openTimerPopup(roomId)}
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
