import type { SettingsProvider, StatsRecorder } from "@/application/ports";
import { RoomSession } from "@/application/RoomSession";
import type { PlayerEvent } from "@/application/SyncEngine";
import type { EffectType } from "@/domain/effects";
import type { ReactionType } from "@/domain/reactions";
import { ReactNotifier } from "@/presentation/content/party/react/ReactNotifier";
import { ChromePersonalStatsRepository } from "@/infrastructure/storage/ChromePersonalStatsRepository";
import { DMM_WEBSOCKET_ENDPOINT, roomUrl } from "@/infrastructure/env";
import type {
  SpaNavigateRequest,
  SpaNavigateResponse,
} from "@/infrastructure/messages";
import { PartyWebSocketClient } from "@/infrastructure/ws/PartyWebSocketClient";

import { getParam } from "../../dom/utils";
import { contentSettings } from "../../party/contentSettings";
import { mountDmmPartyButton } from "../../dom/dmmPartyButton";
import { mountSidebar } from "../../party/react/mountSidebar";
import { mountPlayerControls } from "../../party/react/PlayerControls";
import { sidebarWidth, type SidebarTab } from "../../party/react/sidebarStore";
import { EffectViewCanvas } from "../../party/effects/EffectViewCanvas";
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

// 同期のエンジン（`SyncEngine`）へ渡す video のイベント。エンジンはイベントの中身ではなく、
// そのときのプレイヤーの状態を読んで判断する。
const PLAYER_EVENTS: readonly PlayerEvent[] = [
  "play",
  "playing",
  "pause",
  "seeking",
  "seeked",
  "ratechange",
  "loadeddata",
  "emptied",
  "ended",
  "waiting",
  "canplay",
  "timeupdate",
];

const settings: SettingsProvider = { current: contentSettings.getSnapshot };

const statsRepo = new ChromePersonalStatsRepository();
const stats: StatsRecorder = {
  roomCreated: () => void statsRepo.incrementRoomsCreated(),
  roomJoined: () => void statsRepo.incrementRoomsJoined(),
  reactionSent: (type: ReactionType) => void statsRepo.incrementReaction(type),
  effectSent: (type: EffectType) => void statsRepo.incrementEffect(type),
  connectionEnded: (durationMs: number) =>
    void statsRepo.addConnectionMs(durationMs),
};

const getPlayerContainer = (): HTMLElement | null =>
  document.querySelector<HTMLElement>(SELECTORS.player) ??
  findDmmVideo()?.parentElement ??
  null;

const reactions = new ReactionViewReact(getPlayerContainer);
const effects = new EffectViewCanvas(reactions, getPlayerContainer);
// `session` は player を受け取って作るので、型の循環を切るために両方に注釈を付ける。
const player: PlayerControllerDmm = new PlayerControllerDmm({
  roomId: currentRoomId,
  navigate: spaNavigate,
  onAutoplayMuted: showUnmuteOverlay,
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

const partyParam = getParam("party");
const mode: "create" | "join" | "normal" =
  partyParam === "create"
    ? "create"
    : partyParam === "join"
      ? "join"
      : "normal";

const {
  store: sidebarStore,
  controller: sidebarController,
  backendChecked,
} = mountSidebar({
  onCreateRoom: () => void createRoomIfAllowed(),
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
  service: "dmm-tv",
});

const notifier = new ReactNotifier(sidebarStore);

/**
 * サイドバーの「ルームを作成」。ボタンはメンテナンス中 · 拡張機能が古い間は無効にしているが、
 * ヘルスチェック · バージョン確認の応答より先に押されることがあるので、結果を待ってからここでも
 * 確かめる（待つのは確認の途中に押されたときだけで、上限は 5 秒。待つ間はボタンを無効にする）。
 */
async function createRoomIfAllowed(): Promise<void> {
  sidebarStore.setCreatePending(true);
  try {
    await backendChecked();
  } finally {
    sidebarStore.setCreatePending(false);
  }
  const { connectionStatus, updateRequired } = sidebarStore.getSnapshot();
  if (connectionStatus === "maintenance" || updateRequired) return;
  // 待っている間に重ねて押されても、ルームを 2 つ作らない。
  if (session.inRoom) return;
  // 待っている間にサイト内の移動で再生ページを離れていたら作らない（離れたら退室するのと同じ理由）。
  if (!isPlaybackPath()) return;
  addControlButtons();
  bindPlayerEvents();
  session.createRoom(
    dmmPartId(),
    shareTitle(),
    sidebarStore.getSnapshot().draftRoomSettings,
  );
}

const session: RoomSession = new RoomSession({
  client,
  player,
  sidebar: sidebarController,
  reactions,
  effects,
  notifier,
  settings,
  stats,
  shareLinkFor: roomUrl,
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

/** 今いるルームの id。ゲストは URL、ホストは入室したルームから取る。入室前は null。 */
function currentRoomId(): string | null {
  // `?room_id=`（値なし）は空文字で返るので、?? ではなく || で受ける。
  return getParam("room_id") || session.roomId;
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
/** video が置き換わったら再生イベントを付け直すか（作成・参加で true にし、戻さない）。 */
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
    // 入室の応答に載っている再生状態へ、エンジンが合わせる。合わせ終えるまでは、DMM が
    // 視聴履歴の位置から始める自動の seeking / playing をルームへ流さない。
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
  if (session.inRoom) session.requestSync();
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
  // 再生 · 停止 · シーク · 速度 · 話の切り替えは、エンジンがプレイヤーの状態から見つけて送る。
  // 操作の通知（「再生」「スキップ」など）も、サーバーが操作を受け付けたときにエンジンが出す。
  for (const event of PLAYER_EVENTS) {
    v.addEventListener(event, () => {
      // 置き換えられた古い video のイベントは渡さない。
      if (wiredVideo === v) session.playerEvent(event);
    });
  }
}

/** リアクションとエフェクトのボタン。コントロールバーが描き直されたら `syncWithDom` が出し直す。 */
function addControlButtons(): void {
  controlsWanted = true;
  mountControls();
}

function mountControls(): void {
  const anchor = findControlAnchor();
  if (!anchor) return;
  // ボタンの前（セルの中）に挿すと縦に積まれるので、セルの前に挿してから
  // 並びの末尾（音量の右）へ移す。
  const cell = anchor.closest("div.group") ?? anchor;
  mountPlayerControls({
    anchor: cell,
    settings: contentSettings,
    handlers: {
      onReaction: (type) => {
        if (!session.inRoom) return;
        reactions.play(type, {
          userName: settings.current().userName,
          mode: settings.current().reactionDisplay,
        });
        session.sendReaction(type);
      },
      onEffect: (effect) => {
        if (!session.inRoom) return false;
        effects.play(effect, { userName: settings.current().userName });
        session.sendEffect(effect);
        return true;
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
