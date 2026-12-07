/**
 * DMM TV のページに差し込む部品の場面。DMM の実ページは使わず、同じ目印（aria-label・grid）を
 * 持つ架空の作品ページ・コントロールバーに、実物の注入処理を当てる。
 * 見た目はページへ直接当てる CSS（public/css/style.css · dmm-player.css）。
 */
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useEffect, useRef, useState } from "react";
import {
  MdAdd,
  MdForward10,
  MdPlayArrow,
  MdReplay10,
  MdShare,
  MdVolumeUp,
} from "react-icons/md";

import { constantStore } from "@/components/storageStore";
import { DEFAULT_SETTINGS } from "@/domain/settings";
import { mountDmmPartyButton } from "@/presentation/content/dom/dmmPartyButton";
import { createUnmuteOverlay } from "@/presentation/content/dmm/player/unmuteOverlay";
import { mountPlayerControls } from "@/presentation/content/party/react/PlayerControls";

import "../../public/css/style.css";
import "../../public/css/dmm-player.css";

import { EPISODE_NO, EPISODE_SUB, WORK_TITLE } from "./fixtures";

const meta: Meta = {
  title: "Manual/Dmm",
  parameters: { layout: "fullscreen" },
};
export default meta;

/** DMM のアクションボタン（お気に入り / シェア）に似せた丸いボタン。 */
function DmmActionButton({
  label,
  children,
  as = "button",
}: {
  label: string;
  children: React.ReactNode;
  as?: "button" | "div";
}): React.JSX.Element {
  const className =
    "flex size-12 items-center justify-center rounded-full bg-white/10 text-white transition-colors hover:bg-white hover:text-neutral-900";
  return as === "button" ? (
    <button type="button" aria-label={label} className={className}>
      {children}
    </button>
  ) : (
    <div role="button" aria-label={label} tabIndex={0} className={className}>
      {children}
    </div>
  );
}

/**
 * 作品ページの作品情報（`#detail-header`）。お気に入り・シェアの行（`div.grid`）に、実物の
 * `mountDmmPartyButton` が「パーティールームを作成」を差し込む。
 */
function DetailHeader(): React.JSX.Element {
  const [clicked, setClicked] = useState(0);
  useEffect(() => {
    mountDmmPartyButton({
      owner: "detail",
      shouldRun: () => true,
      onClick: () => setClicked((n) => n + 1),
    });
  }, []);
  return (
    <div className="min-h-[360px] bg-[#0f0f0f] px-12 py-10 font-sans text-white">
      <div id="detail-header">
        <p className="text-3xl font-bold">{`${EPISODE_NO} ${EPISODE_SUB}`}</p>
        <p className="mt-2 text-sm text-neutral-300">
          <span className="mr-2">{WORK_TITLE}</span>
          <span className="mr-2">2026年</span>
          <span className="mr-2">24分</span>
        </p>
        <div className="mt-6 grid grid-flow-col items-center justify-start gap-3">
          <DmmActionButton label="お気に入りボタン">
            <MdAdd className="size-6" aria-hidden />
          </DmmActionButton>
          <DmmActionButton label="シェアボタン" as="div">
            <MdShare className="size-5" aria-hidden />
          </DmmActionButton>
        </div>
      </div>
      <p className="mt-6 text-xs text-neutral-500">
        「パーティールームを作成」を押した回数: {clicked}
      </p>
    </div>
  );
}

/** 作品ページ: お気に入り・シェアの隣に「パーティールームを作成」。 */
export const DetailPartyButton: StoryObj = { render: () => <DetailHeader /> };

/** DMM の下部コントローラのセル（`div.group` に入ったボタン）。 */
function ControlCell({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className="group relative inline-block">
      <button
        type="button"
        name={label}
        aria-label={label}
        className="flex size-11 items-center justify-center rounded-full text-white hover:bg-white/10"
      >
        {children}
      </button>
    </div>
  );
}

/**
 * 再生ページの下部コントローラ。再生・10 秒戻し・10 秒送り・音量が並ぶ `div.grid.grid-flow-col` の
 * 末尾に、実物の `mountPlayerControls`（同期 + リアクション）を足す（content script と同じ場所）。
 */
function BottomController(): React.JSX.Element {
  const rowRef = useRef<HTMLDivElement>(null);
  const [last, setLast] = useState("まだ押していません");
  useEffect(() => {
    const row = rowRef.current;
    const cell = row?.querySelector("div.group");
    if (!row || !cell) return;
    mountPlayerControls({
      anchor: cell,
      settings: constantStore({
        ...DEFAULT_SETTINGS,
        extraReactions: ["2604", "1f44f"],
      }),
      handlers: {
        onSync: () => setLast("シンク"),
        onReaction: (id) => setLast(`リアクション: ${id}`),
        onEffect: (effect) => {
          setLast(`エフェクト: ${effect}`);
          return true;
        },
      },
    });
    // content script と同じく、セルの前にマウントしたものを並びの末尾へ移す。
    const controls = document.getElementById("d-party-player-controls");
    if (controls && controls.parentElement === row) row.appendChild(controls);
  }, []);
  return (
    <div className="flex min-h-[200px] flex-col justify-end bg-gradient-to-b from-[#1a1a2e] to-black px-8 pb-6 font-sans text-white">
      <div className="mb-3 h-1 w-full rounded-full bg-white/30">
        <div className="h-1 w-[62%] rounded-full bg-[#ff2d55]" />
      </div>
      <div className="flex items-center gap-2">
        <div ref={rowRef} className="grid grid-flow-col items-center">
          <ControlCell label="再生・停止を切り替えるボタン">
            <MdPlayArrow className="size-8" aria-hidden />
          </ControlCell>
          <ControlCell label="10秒戻るボタン">
            <MdReplay10 className="size-7" aria-hidden />
          </ControlCell>
          <ControlCell label="10秒進むボタン">
            <MdForward10 className="size-7" aria-hidden />
          </ControlCell>
          <ControlCell label="音声切り替えボタン">
            <MdVolumeUp className="size-7" aria-hidden />
          </ControlCell>
        </div>
      </div>
      <p className="mt-3 text-xs text-neutral-400">
        最後に押したボタン: {last}
      </p>
    </div>
  );
}

/** 再生ページ: 音量ボタンの右に同期と既定 5 種 + エクストラ 2 種のリアクション。 */
export const PlayerControls: StoryObj = { render: () => <BottomController /> };

/**
 * ミュートで始まった再生を解除してもらうオーバーレイ（`createUnmuteOverlay`）。画面全体に
 * 被さり、クリックで消える。
 */
function UnmuteOverlayScene(): React.JSX.Element {
  const [dismissed, setDismissed] = useState(false);
  const hostRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (dismissed) return;
    const host = hostRef.current;
    if (!host) return;
    const overlay = createUnmuteOverlay(() => {
      overlay.remove();
      setDismissed(true);
    });
    host.appendChild(overlay);
    return () => overlay.remove();
  }, [dismissed]);
  return (
    <div
      ref={hostRef}
      className="relative h-[480px] bg-gradient-to-br from-[#1a1a2e] to-[#3a1c4a] font-sans text-white"
    >
      <p className="absolute bottom-4 left-4 text-xs text-neutral-300">
        {dismissed
          ? "解除した（ミュートを戻してホストに合わせ直す）"
          : "オーバーレイをクリックすると消える"}
      </p>
    </div>
  );
}

/** 参加直後にミュートで再生が始まったときの案内。 */
export const UnmuteOverlay: StoryObj = { render: () => <UnmuteOverlayScene /> };
