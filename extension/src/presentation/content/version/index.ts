import { isFixedRoomCode } from "@/domain/fixedRooms";
import type { StreamingService } from "@/domain/settings";
import {
  fixedRoomByCode,
  roomByCode,
  versionCheck,
} from "@/infrastructure/api/generated/d-party";
import { rememberFixedRoom } from "@/infrastructure/storage/fixedRoomStorage";

import { loadServiceEnabled } from "../dom/serviceEnabled";

/**
 * Lobby pages (`/room?code=…` and `/{anime-store,dmm-tv}/lobby/*`): tell the page about this
 * extension through `.chrome_extension_field`.
 *
 * - `data-extension-version` is written first, right away. Versions before 3.0.0 never write it,
 *   so the DMM TV lobby can tell "a pre-DMM version is installed" from "a current one is still
 *   checking" (frontend `components/lobby/extension.tsx`). Versions that do not run on
 *   `/room` never write it there either, which sends that lobby to the one opened by id.
 * - The text is the verdict: `"true"` / `"false"` from the backend's version check, or
 *   `"disabled"` when the settings turn d-party off for this lobby's service.
 *
 * A lobby of a fixed room (`/room?code=` with a 12-character code) is remembered, so the
 * sidebar's "load into a fixed room" lists it first: someone sent here to pick an episode
 * finds the room already chosen.
 */

const SERVICE_LOOKUP_TIMEOUT_MS = 3000;

withField((field) => {
  field.dataset.extensionVersion = chrome.runtime.getManifest().version;
});
void run();
void rememberThisFixedRoom();

/** 固定ルームのロビーなら、その固定ルームを覚える（読み込み先の一覧の先頭に出す）。 */
async function rememberThisFixedRoom(): Promise<void> {
  const { pathname, search } = window.location;
  const code = new URLSearchParams(search).get("code");
  if (pathname !== "/room" || !isFixedRoomCode(code)) return;
  try {
    const response = await fixedRoomByCode(code, {
      signal: AbortSignal.timeout(SERVICE_LOOKUP_TIMEOUT_MS),
    });
    if (response.status === 200) {
      await rememberFixedRoom({ code, name: response.data.name });
    }
  } catch {
    // 覚えられないだけ（読み込み先の一覧で URL から選べないが、ロビーはそのまま動く）。
  }
}

/**
 * このロビーのルームのサービス。id で開くロビーはパスの先頭、コードで開くロビー（`/room`）は
 * backend に聞く。分からなければ（ルームが無い · 応答が無い）`null`。
 */
async function lobbyService(): Promise<StreamingService | null> {
  const { pathname, search } = window.location;
  if (pathname.startsWith("/dmm-tv/")) return "dmm-tv";
  if (pathname.startsWith("/anime-store/")) return "anime-store";
  const code = new URLSearchParams(search).get("code");
  if (!code) return null;
  try {
    // 応答が無いまま待つと判定を書けず、ページは「拡張機能が見つからない」を出す。
    const response = await roomByCode(
      { code },
      { signal: AbortSignal.timeout(SERVICE_LOOKUP_TIMEOUT_MS) },
    );
    return response.status === 200 ? response.data.service : null;
  } catch {
    return null;
  }
}

async function checkVersion(): Promise<boolean> {
  try {
    const response = await versionCheck({
      "extension-version": chrome.runtime.getManifest().version,
    });
    return response.status === 200 && response.data.is_possible;
  } catch {
    return false;
  }
}

async function run(): Promise<void> {
  // `/room` ではサービスを backend に聞くので、バージョン確認と並べて待つ。
  const [service, isPossible] = await Promise.all([
    lobbyService(),
    checkVersion(),
  ]);
  // サービスが分からないときは無効かどうかを確かめない（ルームが無ければ、ページは移動しない）。
  if (service && !(await loadServiceEnabled(service))) {
    withField((field) => (field.innerText = "disabled"));
    return;
  }
  withField((field) => (field.innerText = String(isPossible)));
}

/**
 * Run `fn` on `.chrome_extension_field`. The lobby page (React) may render that element
 * client-side (after hydration), so it can be absent when this script runs. Run immediately if
 * present; otherwise observe the DOM until it appears (with a safety timeout).
 */
function withField(fn: (field: HTMLElement) => void): void {
  const tryRun = (): boolean => {
    const field = document.getElementsByClassName(
      "chrome_extension_field",
    )[0] as HTMLElement | undefined;
    if (!field) return false;
    fn(field);
    return true;
  };

  if (tryRun()) return;

  const observer = new MutationObserver(() => {
    if (tryRun()) observer.disconnect();
  });
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
  });
  window.setTimeout(() => observer.disconnect(), 15000);
}
