import { ActionGuard } from "@/application/ActionGuard";
import type { SettingsProvider, StatsRecorder } from "@/application/ports";
import { RoomSession } from "@/application/RoomSession";
import { DEFAULT_SETTINGS, type Settings } from "@/domain/settings";
import type { ReactionType } from "@/domain/reactions";
import { ReactNotifier } from "@/infrastructure/notifier/ReactNotifier";
import { ChromePersonalStatsRepository } from "@/infrastructure/storage/ChromePersonalStatsRepository";
import { ChromeStorageSettingsRepository } from "@/infrastructure/storage/ChromeStorageSettingsRepository";
import { DMM_WEBSOCKET_ENDPOINT, dmmLobbyUrl } from "@/infrastructure/env";
import type {
  SpaNavigateRequest,
  SpaNavigateResponse,
} from "@/infrastructure/messages";
import { PartyWebSocketClient } from "@/infrastructure/ws/PartyWebSocketClient";

import { getParam } from "../../dom/utils";
import { mountDmmPartyButton } from "../../dom/dmmPartyButton";
import { mountSidebar } from "../../party/react/mountSidebar";
import { mountPlayerControls } from "../../party/react/PlayerControls";
import { sidebarWidth, type SidebarTab } from "../../party/react/sidebarStore";
import { ReactionViewReact } from "../../party/ReactionViewReact";
import { isPlaybackPath } from "../paths";
import {
  PlayerControllerDmm,
  dmmEpisodeTitle,
  dmmPartId,
  findDmmVideo,
} from "./PlayerControllerDmm";
import { UNMUTE_OVERLAY_ID, createUnmuteOverlay } from "./unmuteOverlay";

/**
 * DMM TV の再生ページ（`/vod/playback/on-demand/`）の合成ルート。dアニメストアの
 * `content/party/main.ts` に当たり、差し替えるのはプレイヤーの駆動（`PlayerControllerDmm`）だけ。
 *
 * DMM は SPA で、プレイヤーは後から描かれ、話の切り替えやサイト内の移動で URL と video 要素が
 * 置き換わる。content script は再実行されないので、DOM の変化を見張って付け直す（`syncWithDom`）。
 * 再生ページを離れている間（作品ページへ戻ったときなど）はサイドバーを隠す。
 */

// DMM の DOM の目印。見た目の Tailwind クラスは版で変わるので、name・aria-label・id を使う。
const SELECTORS = {
  // 再生ボタンのセル（`div.group`）が並ぶ `div.grid.grid-flow-col` の末尾へ操作ボタンを足す。
  // 下部のバーは video より遅れて描かれる。上部バーのボタンを代わりにすると右上に出るので使わない。
  controlAnchors: [
    'button[name="再生・停止を切り替えるボタン"]',
    'button[aria-label="再生・停止を切り替えるボタン"]',
  ],
  player: "#vodWrapper",
};

const CONTROLS_HOST_ID = "d-party-player-controls";

// DMM では通知の元がメディアイベントしか無い。他の参加者の操作を当てた直後のイベントは反響なので、
// 通知しない（REMOTE_ECHO_MS）、送らない（REMOTE_SEND_ECHO_MS）。
const REMOTE_ECHO_MS = 1500;
const REMOTE_SEND_ECHO_MS = 800;
// シークバーのドラッグで seeked が続くので、スキップの通知は間引く。
const SKIP_NOTICE_THROTTLE_MS = 1500;
// 話を変えた本人は、DMM が視聴履歴の位置へ飛ばしたあと（loadeddata の後）に自分の位置を知らせる。
const SWITCH_STATE_DELAY_MS = 1500;
// 話を変えた直後の、履歴の位置への自動の seek は「スキップ」として通知しない。
const SWITCH_NOTICE_SUPPRESS_MS = 4000;

const settingsRepo = new ChromeStorageSettingsRepository();
let currentSettings: Settings = DEFAULT_SETTINGS;
const settings: SettingsProvider = { current: () => currentSettings };

/** 今の値をすぐ渡し、以後は変更を渡す。拡張機能を再読み込みした後は読めないので手元の値のまま。 */
const subscribeSettings = (cb: (s: Settings) => void): (() => void) => {
  settingsRepo.getAll().then(cb, () => undefined);
  return settingsRepo.onChange(cb);
};
subscribeSettings((s) => (currentSettings = s));

const statsRepo = new ChromePersonalStatsRepository();
const stats: StatsRecorder = {
  roomCreated: () => void statsRepo.incrementRoomsCreated(),
  roomJoined: () => void statsRepo.incrementRoomsJoined(),
  reactionSent: (type: ReactionType) => void statsRepo.incrementReaction(type),
  connectionEnded: (durationMs: number) =>
    void statsRepo.addConnectionMs(durationMs),
};

const getPlayerContainer = (): HTMLElement | null =>
  document.querySelector<HTMLElement>(SELECTORS.player) ??
  findDmmVideo()?.parentElement ??
  null;

const guard = new ActionGuard();
const reactions = new ReactionViewReact(getPlayerContainer);
// `session` は player を受け取って作るので、型の循環を切るために両方に注釈を付ける。
const player: PlayerControllerDmm = new PlayerControllerDmm({
  guard,
  roomId: currentRoomId,
  isHost: (): boolean => session.isHost,
  navigate: spaNavigate,
  onAutoplayMuted: showUnmuteOverlay,
  onFollowFailed: () =>
    notifier.alert(
      "参加者が別の話へ移りましたが、この画面では自動で移れませんでした。同じ話を開くと同期が続きます",
    ),
});

/** ページ自身のルーター（`window.next.router`）で移る。ページの世界は background 経由で触る。 */
async function spaNavigate(path: string): Promise<boolean> {
  const request: SpaNavigateRequest = { type: "spaNavigate", url: path };
  try {
    const response = await chrome.runtime.sendMessage<
      SpaNavigateRequest,
      SpaNavigateResponse | undefined
    >(request);
    return response?.ok === true;
  } catch {
    return false;
  }
}

const client = new PartyWebSocketClient(DMM_WEBSOCKET_ENDPOINT);

// ?party=create|join
const partyParam = getParam("party");
const mode: "create" | "join" | "normal" =
  partyParam === "create"
    ? "create"
    : partyParam === "join"
      ? "join"
      : "normal";

const { store: sidebarStore, controller: sidebarController } = mountSidebar({
  onCreateRoom: () => {
    // ボタンは無効化しているが、サーバが応答しない間は念のためここでも止める。
    if (sidebarStore.getSnapshot().connectionStatus === "maintenance") return;
    addControlButtons();
    bindPlayerEvents();
    session.createRoom(
      dmmPartId(),
      shareTitle(),
      sidebarStore.getSnapshot().draftRoomSettings,
    );
  },
  onLeave: () => {
    if (!session.inRoom) return;
    session.leave();
    // 「パーティールームを作成」で開き直したときに前のルームの履歴を出さない。
    sidebarStore.resetToCreate();
    sidebarStore.hide();
  },
  onDeleteRoom: () => {
    if (!session.inRoom) return;
    session.deleteRoom();
  },
  onUpdateRoomSettings: (roomSettings) => {
    if (!session.inRoom) return;
    session.updateSetting(roomSettings);
  },
  onTabChange: (tab: SidebarTab) => {
    if (tab === "users") session.requestUserList();
  },
  // DMM のロビーにはタイマー画面が無い。
  showTimerUrl: false,
});

const notifier = new ReactNotifier(sidebarStore);

const session: RoomSession = new RoomSession({
  client,
  player,
  sidebar: sidebarController,
  reactions,
  notifier,
  settings,
  guard,
  stats,
  shareLinkFor: dmmLobbyUrl,
});

sidebarStore.setMode(mode);
if (mode === "join") sidebarStore.setJoined(true);

// お気に入り / シェアの行の「パーティールームを作成」。その場でサイドバーを開く。ルームを抜けた
// あとも開き直せるよう、どのモードでも出す（入室中は隠したサイドバーを出すだけ）。
mountDmmPartyButton({
  owner: "player",
  shouldRun: isPlaybackPath,
  onClick: () => {
    if (sidebarStore.getSnapshot().joined) sidebarStore.show();
    else sidebarStore.setMode("create");
  },
});

/** 今いるルームの id。ゲストは URL、ホストは共有リンクから取る。入室前は null。 */
function currentRoomId(): string | null {
  const fromUrl = getParam("room_id");
  if (fromUrl) return fromUrl;
  const shareUrl = sidebarStore.getSnapshot().shareUrl;
  if (!shareUrl) return null;
  try {
    return new URL(shareUrl).pathname.split("/").filter(Boolean).pop() ?? null;
  } catch {
    return null;
  }
}

// --- サイドバーの配置 ----------------------------------------------------------
// DMM のプレイヤーはビューポート基準（w-full / h-dvh）なので DOM は動かさない。プレイヤー
// （#vodWrapper）だけ幅を詰め、空いた右側へサイドバーを absolute で置く（スクロールで一緒に流れる）。
// padding ではなく width で詰めるのは、上下のコントローラ（absolute; w-full）も一緒に縮めるため。

// DMM の <html> の font-size が 16px でないので、Shadow DOM の Tailwind の rem 基準がずれる。
// ホストに px の CSS 変数を載せて 16px 相当にする（カスタムプロパティは Shadow 境界を越えて継承）。
const SHADOW_SCALE_VARS: Record<string, string> = {
  "--spacing": "4px",
  "--text-xs": "12px",
  "--text-sm": "14px",
  "--text-base": "16px",
  "--text-lg": "18px",
  "--text-xl": "20px",
  "--text-2xl": "24px",
};
const applyShadowScale = (host: HTMLElement): void => {
  for (const [name, value] of Object.entries(SHADOW_SCALE_VARS)) {
    host.style.setProperty(name, value);
  }
};

let sidebarNormalized = false;
const normalizeSidebarScale = (host: HTMLElement): void => {
  if (sidebarNormalized || !host.shadowRoot) return;
  sidebarNormalized = true;
  applyShadowScale(host);
  // サイドバー本体（w-80）をホスト幅いっぱいにする。
  const style = document.createElement("style");
  style.textContent = `[class~="w-80"]{width:100%!important;}`;
  host.shadowRoot.appendChild(style);
};

// トーストのホスト（ReactNotifier が作る）にも同じ補正を当てる。
const toastHost = document.getElementById("d-party-toast-host");
if (toastHost) applyShadowScale(toastHost);

const layoutDmmSidebar = (): void => {
  const host = document.getElementById("d-party-sidebar-host");
  if (!host) return;
  // 再生ページを離れている間は隠す（離れるときに退室している）。
  const playerEl = isPlaybackPath() ? getPlayerContainer() : null;
  host.style.display = playerEl ? "" : "none";
  if (!playerEl) return;
  normalizeSidebarScale(host);

  const width = sidebarWidth(sidebarStore.getSnapshot());
  host.style.width = `${width}px`;
  playerEl.style.boxSizing = "border-box";
  playerEl.style.width = width > 0 ? `calc(100% - ${width}px)` : "";
  playerEl.style.right = width > 0 ? "auto" : "";

  const rect = playerEl.getBoundingClientRect();
  host.style.position = "absolute";
  host.style.top = `${rect.top + window.scrollY}px`;
  host.style.left = `${rect.right + window.scrollX}px`;
  host.style.right = "auto";
  host.style.bottom = "auto";
  host.style.height = `${rect.height || window.innerHeight}px`;
};
layoutDmmSidebar();
sidebarStore.subscribe(layoutDmmSidebar);
window.addEventListener("resize", layoutDmmSidebar);

// --- DOM の変化への追従 -------------------------------------------------------

/** これまでに見た主プレイヤーの video。別の要素に変わったら付け直す。 */
let seenVideo: HTMLVideoElement | null = null;
/** 再生イベントを購読している video。 */
let wiredVideo: HTMLVideoElement | null = null;
/** 入室していて、video が変わっても再生イベントを購読し続けるか。 */
let wireWanted = false;
/** 操作ボタンを出していて、コントロールバーが描き直されても出し直すか。 */
let controlsWanted = false;
let observedPlayer: HTMLElement | null = null;
const playerResize = new ResizeObserver(layoutDmmSidebar);
let wasOnPlayback = isPlaybackPath();

function syncWithDom(): void {
  const onPlayback = isPlaybackPath();
  if (onPlayback !== wasOnPlayback) {
    wasOnPlayback = onPlayback;
    if (!onPlayback) leaveOnExit();
    layoutDmmSidebar();
  }
  if (!onPlayback) return;

  player.noteEpisode();
  const v = findDmmVideo();
  if (v && v !== seenVideo) onVideo(v, seenVideo === null);

  const playerEl = getPlayerContainer();
  if (playerEl && playerEl !== observedPlayer) {
    if (observedPlayer) playerResize.unobserve(observedPlayer);
    playerResize.observe(playerEl);
    observedPlayer = playerEl;
    layoutDmmSidebar();
  }

  if (controlsWanted && !document.getElementById(CONTROLS_HOST_ID)) {
    mountControls();
  }

  // 話数名は video の置き換えより遅れて描かれることがある。
  const title = shareTitle();
  if (title !== sidebarStore.getSnapshot().shareTitle) {
    sidebarStore.setShareTitle(title);
  }
}

/**
 * サイト内の移動で再生ページを離れたら退室する（dアニメストアでプレイヤーのページを閉じるのと
 * 同じ）。残ると、プレイヤーの無いページの状態（0 秒・停止・作品ページの ID）をハートビートで
 * 送ったり、ほかの人の操作で再生ページへ連れ戻されたりする。
 */
function leaveOnExit(): void {
  if (!session.inRoom) return;
  session.leave();
  sidebarStore.resetToCreate();
  sidebarStore.hide();
  notifier.info("再生ページを離れたので、ルームから退室しました");
}

/** 主プレイヤーの video が現れた（`first`）か、別の要素に置き換わった。 */
function onVideo(v: HTMLVideoElement, first: boolean): void {
  seenVideo = v;
  layoutDmmSidebar();
  if (wireWanted) wirePlayerEvents(v);
  if (first && mode === "join") {
    addControlButtons();
    bindPlayerEvents();
    // 入室直後の自動の seeking / playing（DMM の視聴履歴）を送らず、ホストの sync を待つ。
    player.beginSettling();
    session.joinRoom(getParam("room_id") ?? "");
  }
}

syncWithDom();
new MutationObserver(syncWithDom).observe(document.documentElement, {
  childList: true,
  subtree: true,
});

// 全画面中はサイドバーを隠し、戻ったら入る前の状態へ戻す。URL の mode では判断しない
// （再生ページの「パーティールームを作成」で開いたサイドバーは URL が normal のまま）。
let visibleBeforeFullscreen = false;
document.addEventListener("fullscreenchange", () => {
  if (document.fullscreenElement) {
    visibleBeforeFullscreen = sidebarStore.getSnapshot().visible;
    sidebarStore.hide();
  } else if (visibleBeforeFullscreen) {
    sidebarStore.show();
  }
});

function shareTitle(): string {
  return dmmEpisodeTitle() || document.title;
}

// --- ミュートで始まった再生の解除 ---------------------------------------------
// 未操作のページでは音ありの play() が拒まれるので、PlayerControllerDmm はミュートで再生を始める。
// 音を戻すには操作が要るが、ページをクリックさせるとプレイヤーに届いて止まる。画面全体の
// オーバーレイでクリック（かキー操作）を受け止め、ミュートを戻してホストに合わせ直す。

// 再生・一時停止に当たるキーは、オーバーレイを消すだけでプレイヤーには渡さない。
const PLAYER_TOGGLE_KEYS = new Set([" ", "Enter", "k", "K"]);
let unmuteKeyListener: ((event: KeyboardEvent) => void) | null = null;

function showUnmuteOverlay(): void {
  if (document.getElementById(UNMUTE_OVERLAY_ID)) return;
  const overlay = createUnmuteOverlay(unmuteAndCatchUp);
  unmuteKeyListener = (event: KeyboardEvent) => {
    // Esc や修飾キーだけでは、ブラウザが操作と見なさず音を戻せない（戻すと動画が止まる）。
    if (!navigator.userActivation.isActive) return;
    if (PLAYER_TOGGLE_KEYS.has(event.key)) {
      event.preventDefault();
      event.stopPropagation();
    }
    unmuteAndCatchUp();
  };
  window.addEventListener("keydown", unmuteKeyListener, { capture: true });
  document.body.appendChild(overlay);
  overlay.focus({ preventScroll: true });
}

function unmuteAndCatchUp(): void {
  // 戻せなければ、オーバーレイを残して次の操作を待つ。
  if (!player.restoreSound()) return;
  document.getElementById(UNMUTE_OVERLAY_ID)?.remove();
  if (unmuteKeyListener) {
    window.removeEventListener("keydown", unmuteKeyListener, { capture: true });
    unmuteKeyListener = null;
  }
  if (session.inRoom) session.requestSync({ manual: false });
}

// --- プレイヤーのイベント ------------------------------------------------------
// 主プレイヤーは標準の video なので、メディアイベントを購読する。話の切り替えで video が
// 置き換わったら、新しい要素へ付け直す。

function bindPlayerEvents(): void {
  wireWanted = true;
  const v = findDmmVideo();
  if (v) wirePlayerEvents(v);
}

function wirePlayerEvents(v: HTMLVideoElement): void {
  if (wiredVideo === v) return;
  wiredVideo = v;

  // 入室・追従の直後（settling）と、他の参加者の操作を当てた直後は送らない。
  const active = () =>
    guard.available &&
    session.inRoom &&
    !player.isSettling &&
    !player.recentlyApplied(REMOTE_SEND_ECHO_MS);
  // 他の参加者へ操作を通知し、自己通知が無効なら自分にもトーストを出す。
  const announce = (operation: string) => {
    if (player.recentlyApplied(REMOTE_ECHO_MS)) return;
    if (player.recentlySwitched(SWITCH_NOTICE_SUPPRESS_MS)) return;
    session.sendActionNotification(operation);
    if (!currentSettings.selfNotification)
      session.notifySentOperation(operation);
  };
  let lastSkipNoticeAt = 0;

  v.addEventListener("playing", () => {
    if (active()) {
      session.sendVideoOperation("playing");
      announce("play");
    }
    guard.allow();
  });
  v.addEventListener("pause", () => {
    if (active() && v.duration !== v.currentTime) {
      session.sendVideoOperation("pause");
      announce("stop");
    }
    guard.allow();
  });
  v.addEventListener("loadeddata", () => {
    // 入室・追従で来た側: 溜めた基準の状態（話を変えた人の位置）を当てる。無ければホストに合わせる。
    if (player.isSettling) {
      if (player.applyPendingState()) return;
      // ホストには sync を返す相手がいないので、自分の位置のまま通常に戻る。
      if (session.isHost) player.endSettling();
      else if (session.inRoom) session.requestSync({ manual: false });
      return;
    }
    if (active()) {
      // 新しい part_id を再生前に知らせる（dアニメの loadeddata と同じ）。
      session.sendVideoOperation("loaded");
      // 話を変えた本人は、履歴の位置へ飛んだあとの位置を知らせる。
      if (player.recentlySwitched(SWITCH_NOTICE_SUPPRESS_MS)) {
        window.setTimeout(() => {
          if (active()) session.sendVideoOperation("seek");
        }, SWITCH_STATE_DELAY_MS);
      }
    }
    guard.allow();
  });
  v.addEventListener("seeking", () => {
    if (active()) session.sendVideoOperation("seek");
    guard.allow();
  });
  // スキップの通知は位置が定まった seeked で出す（シークバー・10 秒送り戻し・矢印キー）。
  v.addEventListener("seeked", () => {
    if (!active()) return;
    const now = Date.now();
    if (now - lastSkipNoticeAt < SKIP_NOTICE_THROTTLE_MS) return;
    lastSkipNoticeAt = now;
    announce("skip");
  });
  v.addEventListener("ratechange", () => {
    if (active() && v.playbackRate !== 0) {
      session.sendVideoOperation("ratechange");
      // dアニメの速度メニューと同じ形（履歴の「×1.5 倍速」）。
      announce(`ratechange${v.playbackRate}`);
    }
    guard.allow();
  });
}

/** シンクとリアクションのボタン。コントロールバーが描き直されたら `syncWithDom` が出し直す。 */
function addControlButtons(): void {
  controlsWanted = true;
  mountControls();
}

function mountControls(): void {
  const anchor = findControlAnchor();
  if (!anchor) return;
  // セルの前に display:contents で挿すとセルの中で縦積みになるので、いったんセルの前に
  // マウントしてから並びの末尾（音量の右）へ移す。横並びは dmm-player.css が保つ。
  const cell = anchor.closest("div.group") ?? anchor;
  mountPlayerControls({
    anchor: cell,
    initialSettings: currentSettings,
    subscribe: subscribeSettings,
    handlers: {
      onSync: () => {
        if (guard.available && session.inRoom) session.requestSync();
      },
      onReaction: (type) => {
        if (!session.inRoom) return;
        reactions.play(type, {
          userName: currentSettings.userName,
          mode: currentSettings.reactionDisplay,
        });
        session.sendReaction(type);
      },
    },
  });
  const controls = document.getElementById(CONTROLS_HOST_ID);
  const row = cell.parentElement;
  if (controls && row && controls.parentElement === row) {
    row.appendChild(controls);
  }
}

function findControlAnchor(): Element | null {
  for (const selector of SELECTORS.controlAnchors) {
    const el = document.querySelector(selector);
    if (el) return el;
  }
  return null;
}
