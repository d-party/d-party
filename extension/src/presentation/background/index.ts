/**
 * Opens the user manual (/docs) once on first install (onInstalled also fires on reload
 * and update, hence the stored flag), and runs the sidebar's health check,
 * version check, announcement fetch and fixed-room calls, which content scripts
 * cannot fetch under Local Network Access.
 */
import { fetchActiveAnnouncements } from "@/infrastructure/api/announcements";
import {
  createFixedRoom,
  fetchFixedRoomOptions,
} from "@/infrastructure/api/fixedRooms";
import { health, versionCheck } from "@/infrastructure/api/generated/d-party";
import { DOCS_URL } from "@/infrastructure/env";
import type {
  AnnouncementsRequest,
  AnnouncementsResponse,
  FixedRoomCreateRequest,
  FixedRoomCreateResponse,
  FixedRoomsRequest,
  FixedRoomsResponse,
  HealthCheckRequest,
  HealthCheckResponse,
  InjectDmmPlayerRequest,
  SpaNavigateRequest,
  SpaNavigateResponse,
  VersionCheckRequest,
  VersionCheckResponse,
} from "@/infrastructure/messages";

// 旧「使い方」ページの頃からのキー。変えると既存の利用者にもう一度ページが開くので、
// 名前は usage のまま据え置く。
const DOCS_OPENED_KEY = "usagePageOpened";

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason !== chrome.runtime.OnInstalledReason.INSTALL) return;
  void openDocsOnce();
});

async function openDocsOnce(): Promise<void> {
  const stored = await chrome.storage.local.get(DOCS_OPENED_KEY);
  if (stored[DOCS_OPENED_KEY]) return;
  await chrome.storage.local.set({ [DOCS_OPENED_KEY]: true });
  await chrome.tabs.create({ url: DOCS_URL });
}

chrome.runtime.onMessage.addListener(
  (
    message: HealthCheckRequest,
    _sender,
    sendResponse: (response: HealthCheckResponse) => void,
  ) => {
    if (message?.type !== "healthCheck") return undefined;
    health()
      .then((response) => sendResponse({ ok: response.status === 200 }))
      .catch(() => sendResponse({ ok: false }));
    return true; // 非同期に sendResponse するためチャネルを開いたままにする。
  },
);

/**
 * バージョン確認の応答を待つ上限。作成ボタンが応答の前に押されたら結果を待つので、応答の無い
 * backend で作成を止めたままにしない（見切ったら止めない側に倒す）。
 */
const VERSION_CHECK_TIMEOUT_MS = 5000;

chrome.runtime.onMessage.addListener(
  (
    message: VersionCheckRequest,
    _sender,
    sendResponse: (response: VersionCheckResponse) => void,
  ) => {
    if (message?.type !== "versionCheck") return undefined;
    versionCheck(
      { "extension-version": chrome.runtime.getManifest().version },
      { signal: AbortSignal.timeout(VERSION_CHECK_TIMEOUT_MS) },
    )
      .then((response) =>
        sendResponse({
          updateRequired: response.status === 200 && !response.data.is_possible,
        }),
      )
      .catch(() => sendResponse({ updateRequired: false }));
    return true;
  },
);

chrome.runtime.onMessage.addListener(
  (
    message: AnnouncementsRequest,
    _sender,
    sendResponse: (response: AnnouncementsResponse) => void,
  ) => {
    if (message?.type !== "announcements") return undefined;
    // 失敗しても reject せず空の配列で解決する。
    void fetchActiveAnnouncements().then((announcements) =>
      sendResponse({ announcements }),
    );
    return true;
  },
);

chrome.runtime.onMessage.addListener(
  (
    message: FixedRoomsRequest,
    _sender,
    sendResponse: (response: FixedRoomsResponse) => void,
  ) => {
    if (message?.type !== "fixedRooms") return undefined;
    void fetchFixedRoomOptions().then((options) => sendResponse({ options }));
    return true;
  },
);

chrome.runtime.onMessage.addListener(
  (
    message: FixedRoomCreateRequest,
    _sender,
    sendResponse: (response: FixedRoomCreateResponse) => void,
  ) => {
    if (message?.type !== "fixedRoomCreate") return undefined;
    if (typeof message.name !== "string" || typeof message.icon !== "string") {
      sendResponse({ result: { ok: false, reason: "invalid" } });
      return undefined;
    }
    void createFixedRoom(message.name, message.icon).then((result) =>
      sendResponse({ result }),
    );
    return true;
  },
);

/**
 * ページの世界で実行する。Next.js（pages router）は `window.next.router` を公開しているので、
 * それで遷移すると content script が生きたまま話が切り替わる。無ければ false。
 * 関数は文字列化されて渡るので、外の変数を参照しない。
 */
function pushRouteInPage(url: string): boolean {
  const router = (
    window as unknown as {
      next?: { router?: { push?: (href: string) => Promise<unknown> } };
    }
  ).next?.router;
  if (!router?.push) return false;
  void router.push(url);
  return true;
}

const DMM_ORIGIN = "https://tv.dmm.com";

/**
 * DMM TV の再生ページを開いているタブの、最上位のフレームから来たか。`sender.url` は文書を
 * 読み込んだときの URL のままで、サイト内の移動（pushState）では変わらないので、今の URL は
 * タブから読む。
 */
function fromDmmPlayback(sender: chrome.runtime.MessageSender): boolean {
  return (
    sender.origin === DMM_ORIGIN &&
    sender.frameId === 0 &&
    sender.tab?.url?.startsWith(`${DMM_ORIGIN}/vod/playback/on-demand/`) ===
      true
  );
}

chrome.runtime.onMessage.addListener(
  (
    message: SpaNavigateRequest,
    sender,
    sendResponse: (response: SpaNavigateResponse) => void,
  ) => {
    if (message?.type !== "spaNavigate") return undefined;
    const tabId = sender.tab?.id;
    // DMM TV の再生ページから、別の再生ページへの移動だけ受ける。
    if (
      tabId === undefined ||
      !fromDmmPlayback(sender) ||
      typeof message.url !== "string" ||
      !message.url.startsWith("/vod/playback/on-demand/")
    ) {
      sendResponse({ ok: false });
      return undefined;
    }
    chrome.scripting
      .executeScript({
        target: { tabId },
        world: "MAIN",
        func: pushRouteInPage,
        args: [message.url],
      })
      .then((results) => sendResponse({ ok: results[0]?.result === true }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  },
);

chrome.runtime.onMessage.addListener(
  (message: InjectDmmPlayerRequest, sender) => {
    if (message?.type !== "injectDmmPlayer") return undefined;
    const tabId = sender.tab?.id;
    if (tabId === undefined || !fromDmmPlayback(sender)) return undefined;
    void chrome.scripting
      .executeScript({
        target: { tabId, frameIds: [0] },
        files: ["js/content-dmm-player.js"],
      })
      .catch(() => undefined);
    return undefined;
  },
);
