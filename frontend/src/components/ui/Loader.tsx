/**
 * 読み込み中の表示（`@d-party/ui/loader`。拡張機能と共有する）。サイトではここから使う。
 *
 * 見た目の CSS（`loader.css`。約 1100 行）をここで読むので、ローダーを使うページ（ロビー · 統計 ·
 * タイマー）だけに載る。`globals.css` から読むと、トップなど使わないページにも載る。
 */
import "@d-party/ui/loader.css";

export { Loader } from "@d-party/ui/loader";
