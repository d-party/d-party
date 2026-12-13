"use client";

import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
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
import { phrases } from "@/components/ui/phrases";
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
  EXTENSION_TITLE,
  extensionRequiredText,
  LobbyNotice,
  type LobbyNoticeProps,
  LobbyStage,
  ROOM_NOT_FOUND,
} from "./LobbyNotice";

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
  "pending" | "supported" | "outdated" | "disabled" | "missing" | "unmarked";

type RoomState =
  | { status: "loading" }
  | { status: "found"; room: Room }
  | { status: "missing" };

/** 確かめている間の文言（文節に分けてある。題にするときは文節で改行する）。 */
const LOADER_TEXT: Record<Extension, readonly string[]> = {
  pending: ["ルームに", "接続しています"],
  unmarked: ["ルームに", "接続しています"],
  // ルーム情報の到着を待っている間だけ出る。届いていればすぐ移動する。
  supported: ["ルーム情報を", "取得しています"],
  outdated: ["拡張機能の", "バージョンが", "対応していません"],
  disabled: ["d-party の", "設定で", "無効になっています"],
  missing: ["拡張機能が", "インストールされていません"],
};

export interface LobbyViewProps {
  /**
   * どの URL で開いたロビーか（`lib/links.ts` の `RoomLink`）。ルームの引き方と、古い版の
   * 拡張機能の確かめ方が変わる。ページ（server component）からは関数を渡せないので、値で受ける。
   */
  link: RoomLink;
  /**
   * 拡張機能との契約の要素（`ExtensionField`）を呼ぶ側が持っているとき、その ref。渡すと、舞台と
   * 要素を描かずに文言の板だけを描く（常設ルームのロビーが、待っている間から同じ要素を使い続ける。
   * 作り直すと、拡張機能が書いた目印と判定が消える）。
   */
  fieldRef?: React.RefObject<HTMLDivElement | null>;
  /**
   * 呼ぶ側がもう引いてあるルーム（常設ルームのロビーは、状態と一緒に続いている集まりを受け取る）。
   * 渡すと、ここでは引き直さない。後から渡してもよい（待っている間に集まりが始まった）。作り直さずに
   * そのルームへ進むので、拡張機能との契約の要素は同じものを使い続ける。
   */
  initialRoom?: Room;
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
export function LobbyView({
  link,
  fieldRef: givenFieldRef,
  initialRoom,
}: LobbyViewProps): React.JSX.Element {
  const searchParams = useSearchParams();
  const wantsTimer = searchParams.get("timer") === "true";
  const isPopup = searchParams.get("popup") === "1";
  // 確認ページから、対応した版が入っていると分かって戻ってきた。もう確認ページへは送らない。
  const probed = searchParams.get("probed") === "1";

  const [resolved, setResolved] = useState<RoomState>({ status: "loading" });
  // 呼ぶ側が渡したルームがあれば、それを使う（自分で引いた結果より優先する）。
  const room: RoomState = initialRoom
    ? { status: "found", room: initialRoom }
    : resolved;
  const [extension, setExtension] = useState<Extension>("pending");
  // 判定の文言をしばらく見せてから選択肢に切り替える。
  const [noticeShown, setNoticeShown] = useState(false);

  const ownFieldRef = useRef<HTMLDivElement>(null);
  const fieldRef = givenFieldRef ?? ownFieldRef;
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
    if (initialRoom) return;
    let cancelled = false;
    void resolveRoom(link).then((result) => {
      if (cancelled) return;
      setResolved(
        result ? { status: "found", room: result } : { status: "missing" },
      );
    });
    return () => {
      cancelled = true;
    };
  }, [link, initialRoom]);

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
    fieldRef,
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

  let notice: LobbyNoticeProps;
  if (phase === "not-found") {
    notice = ROOM_NOT_FOUND;
  } else if (phase === "disabled") {
    notice = {
      state: "disabled",
      title: (
        <>
          <span className="nw">d-party</span> の<wbr />
          設定で <span className="nw">{serviceName}</span> での
          <wbr />
          利用は
          <wbr />
          無効に
          <wbr />
          なっています
        </>
      ),
      text: phrases(
        "有効にしてから、",
        "もう一度",
        "この",
        "リンクを",
        "開いてください。",
      ),
      how: (
        <>
          ツールバーの <span className="nw">d-party</span>{" "}
          のアイコンから設定を開き、「<span className="nw">d-party</span>{" "}
          の有効化」の「<span className="nw">{serviceName}</span>{" "}
          で有効にする」をオンにします。
        </>
      ),
      actions: (
        <>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="btn btn-pri"
          >
            <RotateCw aria-hidden="true" strokeWidth={2.2} />
            もう一度開く
          </button>
          <a href={`${docPath("settings")}#enable`} className="btn btn-sec">
            <BookOpen aria-hidden="true" strokeWidth={2.1} />
            設定のしかた
          </a>
        </>
      ),
    };
  } else if (phase === "choose") {
    notice = {
      state: extension === "outdated" ? "outdated" : "missing",
      title: EXTENSION_TITLE[extension === "outdated" ? "outdated" : "missing"],
      text: timer
        ? phrases(
            "拡張機能なしでも、",
            "タイマーで",
            "再生状況を",
            "見られます。",
          )
        : extensionRequiredText(serviceName),
      actions: (
        <>
          {timer && (
            <>
              <a href={timerPath(link)} className="btn btn-pri">
                <Clock aria-hidden="true" strokeWidth={2.2} />
                タイマーを見る
              </a>
              <button
                type="button"
                onClick={() => openTimerPopup(link)}
                className="btn btn-sec"
              >
                <PictureInPicture2 aria-hidden="true" strokeWidth={2.1} />
                ポップアップで開く
              </button>
            </>
          )}
          <a
            href={CHROME_WEBSTORE_URL}
            // タイマーが無ければ、これが唯一の選択肢になる。
            className={timer ? "btn btn-sec" : "btn btn-pri"}
          >
            <Download aria-hidden="true" strokeWidth={2.2} />
            {extension === "outdated" ? "アップデートする" : "インストールする"}
          </a>
        </>
      ),
    };
  } else if (extension === "supported") {
    // 拡張機能が入っていると分かった。ルーム情報を待つ間 · 移動する間は、看板でプレイヤーまで灯す。
    notice = {
      state: "supported",
      title: phrases(...LOADER_TEXT[redirectUrl ? "pending" : "supported"]),
    };
  } else {
    notice = { state: "checking", caption: LOADER_TEXT[extension].join("") };
  }

  if (givenFieldRef) return <LobbyNotice {...notice} />;
  return (
    <LobbyStage>
      <ExtensionField ref={fieldRef} />
      <LobbyNotice {...notice} />
    </LobbyStage>
  );
}
