import {
  DEFAULT_SETTINGS,
  type StreamingService,
  isServiceEnabled,
} from "@/domain/settings";
import { ChromeStorageSettingsRepository } from "@/infrastructure/storage/ChromeStorageSettingsRepository";

/**
 * 設定の「d-party の有効化」（`enableAnimeStore` / `enableDmmTv`）をページに当てる。
 *
 * - プレイヤーのページ（サイドバー・WebSocket を持つ）は、開いたときに一度だけ確かめ、無効なら
 *   何も起動しない（`loadServiceEnabled`）。入室中に止めると同期が半端になるので、切り替えは
 *   再読み込みで反映する。
 * - ボタンを差し込むだけのページ（一覧・作品ページ）は設定の変化に追従し、無効の間は `<html>` の
 *   `dparty-off` で差し込んだ要素を隠す（`public/css/style.css`）。
 */

const OFF_CLASS = "dparty-off";

/** 設定を読めなければ既定（有効）として扱う（拡張機能の再読み込み直後など）。 */
export async function loadServiceEnabled(
  service: StreamingService,
): Promise<boolean> {
  try {
    const settings = await new ChromeStorageSettingsRepository().getAll();
    return isServiceEnabled(settings, service);
  } catch {
    return isServiceEnabled(DEFAULT_SETTINGS, service);
  }
}

/** 差し込んだ要素を、無効の間だけ隠す。 */
export function reflectServiceEnabled(enabled: boolean): void {
  document.documentElement.classList.toggle(OFF_CLASS, !enabled);
}
