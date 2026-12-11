import type { SettingsProvider, StatsRecorder } from "@/application/ports";
import { RoomSession } from "@/application/RoomSession";
import type { PlayerEvent } from "@/application/SyncEngine";
import type { EffectType } from "@/domain/effects";
import type { NavHint } from "@/domain/protocol";
import type { ReactionType } from "@/domain/reactions";
import { ReactNotifier } from "@/presentation/content/party/react/ReactNotifier";
import { ChromePersonalStatsRepository } from "@/infrastructure/storage/ChromePersonalStatsRepository";
import { WEBSOCKET_ENDPOINT, roomUrl } from "@/infrastructure/env";
import { PartyWebSocketClient } from "@/infrastructure/ws/PartyWebSocketClient";

import { getParam, toHttpUrl } from "../dom/utils";
import { contentSettings } from "./contentSettings";
import { PlayerControllerDom, episodeTitle } from "./PlayerControllerDom";
import { mountSidebar } from "./react/mountSidebar";
import { mountPipButton } from "./react/PipButton";
import { mountPlayerControls } from "./react/PlayerControls";
import type { SidebarTab } from "./react/sidebarStore";
import { EffectViewCanvas } from "./effects/EffectViewCanvas";
import { ReactionViewReact } from "./ReactionViewReact";

/** Player page (sc_d_pc): wires the player and the sidebar to a {@link RoomSession}. */

const video = () => document.getElementById("video") as HTMLVideoElement;
/** video の readyState。これ以上なら loadeddata は過ぎている。 */
const HAVE_CURRENT_DATA = 2;
const byClass = (cls: string) =>
  document.getElementsByClassName(cls)[0] as HTMLElement | undefined;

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

const reactions = new ReactionViewReact();
const effects = new EffectViewCanvas(reactions);
// `session` は player を受け取って作るので、型の循環を切るために両方に注釈を付ける。
const player: PlayerControllerDom = new PlayerControllerDom({
  // ゲストは URL、ホストは入室したルームから取る（`?room_id=`（値なし）は空文字で返る）。
  roomId: (): string | null => getParam("room_id") || session.roomId,
});
const client = new PartyWebSocketClient(WEBSOCKET_ENDPOINT);

// Mode comes from the URL (?party=create|join).
const partyParam = getParam("party");
const mode =
  partyParam === "create" || partyParam === "join" ? partyParam : "normal";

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

const {
  store: sidebarStore,
  controller: sidebarController,
  backendChecked,
} = mountSidebar({
  onCreateRoom: () => void createRoomIfAllowed(),
  onLeave: () => {
    if (!session.inRoom) return;
    session.leave();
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
});

// Keep toasts over the player, not under the sidebar.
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
  addControlButtons();
  bindPlayerEvents();
  // タイトルは OGP 用。取れなければ空文字。
  session.createRoom(
    getParam("partId") ?? "",
    episodeTitle(),
    sidebarStore.getSnapshot().draftRoomSettings,
  );
}

const session: RoomSession = new RoomSession({
  client,
  shareLinkFor: roomUrl,
  player,
  sidebar: sidebarController,
  reactions,
  effects,
  notifier,
  settings,
  stats,
});

sidebarStore.setMode(mode);
if (mode === "join") sidebarStore.setJoined(true);

let playerEventsBound = false;

// 入口（index.ts）が設定を読んでからこのファイルを読むので、load や loadeddata がもう過ぎている
// ことがある。そのときはすぐに呼ぶ。
whenLoaded(() => {
  // join は loadeddata の後でプライミングする。
  if (mode === "create") primePausedOverlay();
  nextPageAnotherTab();
});

mountPipControl();

document.addEventListener("fullscreenchange", () => {
  if (document.fullscreenElement) {
    sidebarStore.hide();
  } else if (mode !== "normal") {
    sidebarStore.show();
  }
});

const updateTitle = (): void => {
  const title = document.querySelector("title");
  if (title) title.textContent = player.getTitle();
  sidebarStore.setShareTitle(episodeTitle());
};
video().addEventListener("loadeddata", updateTitle);

const joinOnFirstLoad = (): void => {
  if (mode !== "join") return;
  addControlButtons();
  bindPlayerEvents();
  // inRoom が false のうちにプライミングし、その再生・停止をルームへ流さない。
  primePausedOverlay(() => session.joinRoom(getParam("room_id") ?? ""));
};
if (video().readyState >= HAVE_CURRENT_DATA) {
  updateTitle();
  joinOnFirstLoad();
} else {
  video().addEventListener("loadeddata", joinOnFirstLoad, { once: true });
}

function whenLoaded(fn: () => void): void {
  if (document.readyState === "complete") fn();
  else window.addEventListener("load", fn, { once: true });
}

function bindPlayerEvents(): void {
  if (playerEventsBound) return;
  playerEventsBound = true;
  const v = video();

  // 再生 · 停止 · シーク · 速度 · 話の切り替えは、エンジンがプレイヤーの状態から見つけて送る。
  // 操作の通知（「再生」「スキップ」など）も、サーバーが操作を受け付けたときにエンジンが出す。
  for (const event of PLAYER_EVENTS) {
    v.addEventListener(event, () => session.playerEvent(event));
  }
  v.addEventListener("playing", () => v.setAttribute("autoplay", ""));

  // 「次の話」「前の話」は、押した時点で同じ話にいる全員へ知らせて一緒に移る（移り終えた人の
  // loaded で、ルームの話が決まる）。届いた操作を当てるためのクリックは送り返さない。
  const hint = (operation: NavHint) => () => {
    if (!player.isApplyingHint) session.localHint(operation);
  };
  bindById("nextThumbinner", hint("next_thumbnail"));
  bindClass("nextButton", hint("next"));
  bindClass("prevButton", () => {
    const prevPopup = document.getElementById("prevPopupInReTop");
    if (!prevPopup?.classList.contains("show")) hint("prev")();
  });
  bindById("prevThumbinner", hint("prev_thumbnail"));
}

/**
 * 同期前の動画を「停止＋中央 ▶」で見せる。
 *
 * ▶ オーバーレイ（#pauseInfo）は「再生中 → 一時停止」の遷移でしか出ないので、
 * ミュートで再生してから .backArea のネイティブ一時停止を通す。
 *
 * pause イベントは非同期に届く。先に `done`（inRoom を true にする）を呼ぶと、
 * この一時停止が自分の操作としてルームへ流れ、ホストまで止まる。だから pause を
 * 観測してから `done` を呼ぶ。再生できないときはそのまま `done` を呼ぶ。
 */
function primePausedOverlay(done?: () => void): void {
  const v = video();
  const wasMuted = v.muted;
  v.muted = true;
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    v.muted = wasMuted;
    done?.();
  };
  const pauseNow = () => {
    if (v.paused) {
      finish();
      return;
    }
    const onPaused = () => {
      v.removeEventListener("pause", onPaused);
      finish();
    };
    v.addEventListener("pause", onPaused);
    byClass("backArea")?.click(); // ネイティブ一時停止 → ▶ を描画
    // pause が来なくても join はする。
    window.setTimeout(finish, 800);
  };
  if (!v.paused) {
    pauseNow();
    return;
  }
  const onPlaying = () => {
    v.removeEventListener("playing", onPlaying);
    pauseNow();
  };
  v.addEventListener("playing", onPlaying);
  void v.play().catch(() => finish());
}

function bindById(id: string, handler: () => void): void {
  const el = document.getElementById(id);
  if (el) el.onclick = handler;
}

function bindClass(cls: string, handler: () => void): void {
  const el = byClass(cls);
  if (el) el.onclick = handler;
}

function addControlButtons(): void {
  const space = document.getElementsByClassName("space")[0];
  if (!space) return;
  mountPlayerControls({
    anchor: space,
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
}

/** Local only; not sent to the room. */
async function togglePictureInPicture(): Promise<void> {
  const v = video();
  if (!document.pictureInPictureEnabled || v.disablePictureInPicture) {
    notifier.alert(
      "このブラウザ／動画ではピクチャーインピクチャーを利用できません",
    );
    return;
  }
  try {
    if (document.pictureInPictureElement) {
      await document.exitPictureInPicture();
    } else {
      await v.requestPictureInPicture();
    }
  } catch {
    notifier.alert("ピクチャーインピクチャーの切り替えに失敗しました");
  }
}

/**
 * Left of the native fullscreen button. The control bar is built after the video
 * initializes, so wait for that button.
 */
function mountPipControl(): void {
  const mount = (fullscreenButton: Element): void => {
    mountPipButton({
      fullscreenButton,
      settings: contentSettings,
      onToggle: () => void togglePictureInPicture(),
    });
  };

  // `.fullscreen` is also set on containers in fullscreen mode.
  const findButton = () => document.querySelector(".fullscreen.mainButton");

  const existing = findButton();
  if (existing) {
    mount(existing);
    return;
  }
  const observer = new MutationObserver(() => {
    const el = findButton();
    if (el) {
      observer.disconnect();
      mount(el);
    }
  });
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
  });
}

function nextPageAnotherTab(): void {
  const callback = () => {
    // ページの CSP がインライン script を禁じるので、ページ側のハンドラは外さず
    // onclick を直接差し替える。
    document.querySelectorAll<HTMLElement>(".recommend").forEach((item) => {
      item.onclick = () => {
        // javascript: などを踏まないよう http(s) に限る。
        const raw = item.querySelector("input")?.getAttribute("value");
        const next = raw ? toHttpUrl(raw) : null;
        if (next) window.location.href = next;
      };
    });
  };
  const target = document.querySelector("#swiper-wrapper");
  if (settings.current().autoAnotherTab && target) {
    new MutationObserver(callback).observe(target, {
      childList: true,
      subtree: true,
    });
  }
}
