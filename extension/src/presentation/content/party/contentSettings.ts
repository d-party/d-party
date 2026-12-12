import type { SettingsProvider } from "@/application/ports";
import { createStorageStore } from "@/components/storageStore";
import { DEFAULT_SETTINGS } from "@/domain/settings";
import { ChromeStorageSettingsRepository } from "@/infrastructure/storage/ChromeStorageSettingsRepository";

/**
 * プレイヤーのページ（dアニメストア・DMM TV）の content script が読む設定の写し。
 * 読み込むまでは既定値で、以後は `chrome.storage.sync` の変更に追従する。拡張機能を再読み込み
 * した後のページでは読めないので、手元の値のまま続ける。React の部品は `useSyncExternalStore`
 * で、それ以外は `getSnapshot()` で読む。
 */
export const contentSettings = createStorageStore(
  () => DEFAULT_SETTINGS,
  new ChromeStorageSettingsRepository(),
);
// ページを閉じるまで監視し続ける（部品が 1 つも描かれていない間も最新の値を持つ）。
contentSettings.subscribe(() => undefined);

/** `RoomSession` へ渡す設定（`SettingsProvider`）。読むたびに今の写しを返す。 */
export const contentSettingsProvider: SettingsProvider = {
  current: contentSettings.getSnapshot,
};
