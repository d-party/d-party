import type { InjectDmmPlayerRequest } from "@/infrastructure/messages";

import { loadServiceEnabled } from "../dom/serviceEnabled";
import "./detail";
import { isPlaybackPath } from "./paths";

/**
 * DMM TV（`https://tv.dmm.com/*`）の入口。DMM は SPA で、サイト内の移動（作品ページ → 再生
 * ページなど）では content script が読み直されないので、パスで処理を選ぶ。
 *
 * - 作品ページの「パーティールームを作成」（`./detail`）は常に動き、作品ページでだけ出す。
 * - 再生ページの本体（`./player/main` → `js/content-dmm-player.js`）は大きいので、再生ページに
 *   入ったとき（読み込み時でもサイト内の移動でも）に一度だけ、設定の「DMM TV で有効にする」が
 *   オンなら background に入れてもらう。以後は残り、再生ページを離れている間はサイドバーを隠す。
 */

let started = false;
const observer = new MutationObserver(startPlayerOnPlayback);
observer.observe(document.documentElement, { childList: true, subtree: true });
startPlayerOnPlayback();

function startPlayerOnPlayback(): void {
  if (started || !isPlaybackPath()) return;
  started = true;
  observer.disconnect();
  void loadServiceEnabled("dmm-tv").then((enabled) => {
    if (!enabled) return;
    const request: InjectDmmPlayerRequest = { type: "injectDmmPlayer" };
    chrome.runtime.sendMessage(request).catch(() => undefined);
  });
}
