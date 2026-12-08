import type { StreamingService } from "@/domain/settings";
import {
  roomByCode,
  versionCheck,
} from "@/infrastructure/api/generated/d-party";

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
 */

withField((field) => {
  field.dataset.extensionVersion = chrome.runtime.getManifest().version;
});
void run();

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
    const response = await roomByCode({ code });
    return response.status === 200 ? response.data.service : null;
  } catch {
    return null;
  }
}

async function run(): Promise<void> {
  const service = await lobbyService();
  // サービスが分からないときは無効かどうかを確かめない（ルームが無ければ、ページは移動しない）。
  if (service && !(await loadServiceEnabled(service))) {
    withField((field) => (field.innerText = "disabled"));
    return;
  }
  const version = chrome.runtime.getManifest().version;
  let isPossible = false;
  try {
    const response = await versionCheck({ "extension-version": version });
    if (response.status === 200) {
      isPossible = response.data.is_possible;
    }
  } catch {
    isPossible = false;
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
