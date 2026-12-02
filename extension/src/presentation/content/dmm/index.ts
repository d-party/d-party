import { loadServiceEnabled } from "../dom/serviceEnabled";
import "./detail";
import { isPlaybackPath } from "./paths";

/**
 * DMM TV（`https://tv.dmm.com/*`）の入口。DMM は SPA で、サイト内の移動（作品ページ → 再生
 * ページなど）では content script が読み直されないので、1 本の script がパスで処理を選ぶ。
 *
 * - 作品ページの「パーティールームを作成」（`./detail`）は常に動き、作品ページでだけ出す。
 * - 再生ページの本体（`./player/main`）は、再生ページに入ったとき（読み込み時でもサイト内の
 *   移動でも）に一度だけ、設定の「DMM TV で有効にする」がオンなら読む。以後は残り、再生ページを
 *   離れている間はサイドバーを隠す。rspack の `output.asyncChunks: false` で同じファイルに入る。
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
    if (enabled) void import("./player/main");
  });
}
