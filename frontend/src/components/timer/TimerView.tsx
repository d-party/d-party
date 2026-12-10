"use client";

import { useEffect, useState } from "react";
import { Pause, PictureInPicture2, Play, Radio } from "lucide-react";

import { Loader } from "@/components/loader/Loader";
import { openTimerPopup } from "@/components/timer/openTimerPopup";
import { WEBSOCKET_ENDPOINT } from "@/infrastructure/env";
import type { RoomLink } from "@/lib/links";
import {
  TimerSpectatorClient,
  type TimerPlayback,
} from "@/infrastructure/ws/timerClient";

type Status = "connecting" | "live" | "ended" | "not-found";

/** 最後に受けた再生状態と、それを受けた時刻（`performance.now()`）。 */
type Anchor = TimerPlayback & { at: number };

// 秒表示なので 250ms 間隔で足りる。
const TICK_MS = 250;

function formatTime(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return hh > 0 ? `${hh}:${pad(mm)}:${pad(ss)}` : `${pad(mm)}:${pad(ss)}`;
}

/**
 * タイマー画面。`spectate` の応答と `video_operation` を受けるたびに基準点（位置・再生中か・倍率・時刻）を
 * 更新し、`再生中 ? time + 経過 × rate : time` で表示する。基準はサーバーが持つルームの再生状況で、
 * 操作のたびと、ホストの 5 秒ごとの定期報告のたびに、その時点の位置が届く。
 */
export function TimerView({
  roomId,
  link,
  initialTitle,
  popup = false,
}: {
  /** spectate で観るルームの id。 */
  roomId: string;
  /** このタイマーを開いているロビー。別窓も同じ開き方で開く。 */
  link: RoomLink;
  /** ロビー解決 API の作品名。WS から届くまでの表示に使う。 */
  initialTitle: string;
  /** 別窓で開いたとき、全面を占める。 */
  popup?: boolean;
}): React.JSX.Element {
  const [status, setStatus] = useState<Status>("connecting");
  const [liveTitle, setLiveTitle] = useState("");
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const [now, setNow] = useState(0);

  useEffect(() => {
    const client = new TimerSpectatorClient(WEBSOCKET_ENDPOINT, roomId, {
      onAck: (title) => {
        setStatus("live");
        if (title) setLiveTitle(title);
      },
      onPlayback: (playback, title) => {
        setAnchor({ ...playback, at: performance.now() });
        setStatus("live");
        if (title) setLiveTitle(title);
      },
      onDisconnected: () => setStatus("connecting"),
      onEnded: (reason) =>
        setStatus(reason === "failed_spectate" ? "not-found" : "ended"),
    });
    client.connect();
    return () => client.close();
  }, [roomId]);

  const playing = anchor?.playing ?? false;

  useEffect(() => {
    if (!playing) return;
    const tick = window.setInterval(() => setNow(performance.now()), TICK_MS);
    return () => window.clearInterval(tick);
  }, [playing]);

  // now は基準点より古いことがある（受信直後・一時停止中）。そのときは経過 0 として扱う。
  const position =
    anchor === null
      ? null
      : anchor.playing
        ? anchor.time + (Math.max(0, now - anchor.at) / 1000) * anchor.rate
        : anchor.time;

  if (status === "not-found") {
    return (
      <Centered popup={popup}>
        <p className="text-xl font-black sm:text-2xl">
          ルームが見つかりませんでした
        </p>
        <p className="text-body">
          リンクが正しいか、ルームがまだ有効かをご確認ください。
        </p>
      </Centered>
    );
  }

  if (status === "ended") {
    return (
      <Centered popup={popup}>
        <p className="text-xl font-black sm:text-2xl">配信が終了しました</p>
        <p className="text-body">ホストがルームを退出または削除しました。</p>
      </Centered>
    );
  }

  return (
    <Centered popup={popup}>
      <div className="flex items-center gap-2 text-sm font-bold text-mute">
        {status === "live" ? (
          <Radio className="size-4 text-red-ink" aria-hidden />
        ) : (
          // 点滅させない。つないでいる間は小さなローディング（動きを減らす設定では止まる）。
          <Loader size="sm" label="" />
        )}
        {status === "live" ? "同期中" : "接続しています"}
      </div>

      <p className="max-w-xl text-lg font-bold text-balance text-ink">
        {liveTitle || initialTitle || "視聴中の作品"}
      </p>

      <div
        className="num text-6xl leading-none font-bold text-ink"
        role="timer"
        aria-live="off"
      >
        {position === null ? "--:--" : formatTime(position)}
      </div>

      <div className="flex items-center gap-1.5 text-sm text-mute">
        {playing ? (
          <>
            <Play className="size-4 text-red-ink" aria-hidden /> 再生中
          </>
        ) : (
          <>
            <Pause className="size-4" aria-hidden /> 一時停止中
          </>
        )}
      </div>

      {anchor === null && (
        <p className="text-xs text-mute">
          再生状況を待っています…（数秒で表示されます）
        </p>
      )}

      {/* すでに別窓（ポップアップ）で開いているときは出さない。 */}
      {!popup && (
        <button
          type="button"
          onClick={() => openTimerPopup(link)}
          className="btn btn-sec btn-sm mt-3"
        >
          <PictureInPicture2 aria-hidden />
          別窓（ポップアップ）で開く
        </button>
      )}
    </Centered>
  );
}

function Centered({
  children,
  popup = false,
}: {
  children: React.ReactNode;
  popup?: boolean;
}): React.JSX.Element {
  return (
    <div
      className={
        popup
          ? // ポップアップ小窓では Header/Footer を覆って全面に表示する。
            "fixed inset-0 z-50 flex flex-col items-center justify-center gap-3 overflow-y-auto bg-background px-4 text-center"
          : "wrap flex min-h-[60vh] flex-col items-center justify-center gap-4 pt-16 text-center"
      }
    >
      {children}
    </div>
  );
}
