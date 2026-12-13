import { createRoot } from "react-dom/client";

import { requestAnnouncements } from "@/infrastructure/api/announcements";
import {
  requestCreateFixedRoom,
  requestFixedRoomOptions,
} from "@/infrastructure/api/fixedRooms";
import { rememberFixedRoom } from "@/infrastructure/storage/fixedRoomStorage";
import type {
  HealthCheckRequest,
  HealthCheckResponse,
  VersionCheckRequest,
  VersionCheckResponse,
} from "@/infrastructure/messages";
import { applyTheme } from "@/styles/theme";
import { PortalContainerContext } from "@d-party/ui";

import { attachShadowStyles } from "./shadowStyles";
import { Sidebar, type SidebarProps } from "./Sidebar";
import type { FixedRoomSource } from "@/domain/fixedRooms";
import { SidebarController, SidebarStore, sidebarWidth } from "./sidebarStore";

export type SidebarHandlers = Omit<SidebarProps, "store">;

/** 常設ルームの一覧と作成。content script からは backend を直接叩けないので background に任せる。 */
const FIXED_ROOMS: FixedRoomSource = {
  load: requestFixedRoomOptions,
  create: requestCreateFixedRoom,
};

export interface MountedSidebar {
  store: SidebarStore;
  controller: SidebarController;
  /**
   * 最初のヘルスチェックとバージョン確認が終わったら解決する（結果は `store` の `connectionStatus` と
   * `updateRequired`）。確認はサイドバーを初めて表示したときに始まるので、作成ボタンを押した時点では
   * 始まっている。応答の前に押されたときに、結果を待ってから作成するかを決めるためのもの。
   * 待つのは `BACKEND_CHECK_WAIT_MS` まで（過ぎたら止めない側に倒す）で、reject しない。
   */
  backendChecked: () => Promise<void>;
}

/**
 * Mounts the sidebar into a Shadow DOM host placed beside the video (the video
 * wrapper moves into a flex row), so it pushes the player aside instead of
 * covering it. Falls back to a fixed overlay when the wrapper is missing.
 */
export function mountSidebar(handlers: SidebarHandlers): MountedSidebar {
  const store = new SidebarStore();
  const controller = new SidebarController(store);

  const host = document.createElement("div");
  host.id = "d-party-sidebar-host";

  const videoWrapper = document.querySelector<HTMLElement>(".videoWrapper");
  if (videoWrapper?.parentElement) {
    const playerWrapper = document.createElement("div");
    playerWrapper.id = "d-party-player-wrapper";
    playerWrapper.style.cssText =
      "display:flex;width:100%;height:100%;align-items:stretch;";
    videoWrapper.parentElement.insertBefore(playerWrapper, videoWrapper);
    playerWrapper.appendChild(videoWrapper);
    videoWrapper.style.flex = "1 1 auto";
    videoWrapper.style.minWidth = "0";
    host.style.cssText =
      "flex:0 0 auto;height:100%;overflow:hidden;transition:width 0.22s ease;";
    playerWrapper.appendChild(host);
  } else {
    host.style.cssText =
      "position:fixed;top:0;right:0;height:100vh;overflow:hidden;z-index:2147483000;transition:width 0.22s ease;";
    document.body.appendChild(host);
  }

  const applyWidth = () => {
    host.style.width = `${sidebarWidth(store.getSnapshot())}px`;
  };
  applyWidth();
  store.subscribe(applyWidth);

  const shadow = host.attachShadow({ mode: "open" });
  attachShadowStyles(shadow);

  const mountPoint = document.createElement("div");
  mountPoint.style.height = "100%";
  applyTheme(mountPoint);
  shadow.appendChild(mountPoint);

  createRoot(mountPoint).render(
    <PortalContainerContext value={mountPoint}>
      <Sidebar
        store={store}
        {...handlers}
        loadAnnouncements={requestAnnouncements}
        fixedRooms={FIXED_ROOMS}
      />
    </PortalContainerContext>,
  );

  const backendChecked = scheduleBackendChecks(store);
  rememberFixedRooms(store);

  return { store, controller, backendChecked };
}

/**
 * 入った常設ルーム（読み込んだ · 招待で入った）を覚え、次に「常設ルームに読み込む」を開いたときの
 * 一覧に出す（最後に入ったものが先頭）。
 */
function rememberFixedRooms(store: SidebarStore): void {
  let remembered: string | null = null;
  store.subscribe(() => {
    const code = store.getSnapshot().fixedRoom?.code ?? null;
    if (code === remembered) return;
    // 退室で null に戻す。同じ常設ルームへ入り直したときも、入った時刻を新しくする。
    remembered = code;
    if (code) void rememberFixedRoom(code);
  });
}

/** メンテナンス中に復旧を確かめ直す間隔。 */
const HEALTH_RECHECK_MS = 30_000;

/**
 * 作成ボタンが確認の応答より先に押されたとき、結果を待つ上限。応答の無い backend で作成を
 * 止めたままにしない（background のバージョン確認の見切りと同じ 5 秒）。
 */
const BACKEND_CHECK_WAIT_MS = 5000;

/**
 * 初回表示時に、ヘルスチェックと拡張機能のバージョン確認をする。
 *
 * - ヘルスチェックが失敗したら `"maintenance"` にする。メンテナンス中は一定間隔で確かめ直し、
 *   通ったら `"idle"` に戻す（ルーム作成ボタンが再び押せる）。
 * - backend が求める版（`CHROME_EXTENSION_REQUIRED_VERSION`）に届いていなければ
 *   `updateRequired` を立て、ルームを作らせずにアップデートを促す。
 *
 * fetch は background に任せる。公開ページから localhost への fetch は Chrome の
 * Local Network Access で止められるが、host_permissions を持つ background は通る。
 *
 * 返す関数は、最初のヘルスチェックとバージョン確認の終わりを `BACKEND_CHECK_WAIT_MS` まで待つ
 * （まだ始まっていなければ、すぐ解決する）。
 */
function scheduleBackendChecks(store: SidebarStore): () => Promise<void> {
  let checks: Promise<unknown> | null = null;
  const unsubscribe = store.subscribe(() => {
    if (!store.getSnapshot().visible) return;
    unsubscribe();
    checks = Promise.all([checkHealth(store), checkVersion(store)]);
  });
  return async () => {
    if (checks === null) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      checks,
      new Promise((resolve) => {
        timer = setTimeout(resolve, BACKEND_CHECK_WAIT_MS);
      }),
    ]);
    clearTimeout(timer);
  };
}

/**
 * 1 度だけ確かめる。版はページを開いている間は変わらない（拡張機能が更新されたら、
 * content script はページの読み込み直しで入れ替わる）。確かめられなかったとき（応答が無い
 * ときは background が `VERSION_CHECK_TIMEOUT_MS` で見切る）は止めない（backend が落ちている
 * なら、ヘルスチェックの方が止める）。
 */
async function checkVersion(store: SidebarStore): Promise<void> {
  const request: VersionCheckRequest = { type: "versionCheck" };
  try {
    const response = await chrome.runtime.sendMessage<
      VersionCheckRequest,
      VersionCheckResponse | undefined
    >(request);
    if (response?.updateRequired === true) store.setUpdateRequired(true);
  } catch {
    // background に届かない（拡張機能が更新・無効化された後の古い content script など）。
  }
}

/**
 * 通らない間は `maintenance` にして 30 秒ごとにやり直し、通ったら元へ戻す。返す Promise は
 * 1 回目の結果を出したら解決する（やり直しは待たない）。
 */
async function checkHealth(store: SidebarStore): Promise<void> {
  const healthy = await isBackendHealthy();
  const { connectionStatus } = store.getSnapshot();
  if (healthy) {
    if (connectionStatus === "maintenance") store.setConnectionStatus("idle");
    return;
  }
  // 入室できているなら WebSocket は生きているので、表示を変えない。再接続中は
  // RoomSession が結果（接続中 / 接続失敗）を出す。
  if (connectionStatus === "connected" || connectionStatus === "reconnecting") {
    return;
  }
  if (connectionStatus !== "maintenance") {
    store.setConnectionStatus("maintenance");
  }
  setTimeout(() => void checkHealth(store), HEALTH_RECHECK_MS);
}

async function isBackendHealthy(): Promise<boolean> {
  const request: HealthCheckRequest = { type: "healthCheck" };
  try {
    const response = await chrome.runtime.sendMessage<
      HealthCheckRequest,
      HealthCheckResponse | undefined
    >(request);
    return response?.ok === true;
  } catch {
    return false;
  }
}
