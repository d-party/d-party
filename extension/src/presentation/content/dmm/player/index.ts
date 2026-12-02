import { loadServiceEnabled } from "../../dom/serviceEnabled";

/**
 * DMM TV の再生ページの入口。設定の「DMM TV で有効にする」がオフなら何も起動しない。
 * 本体（サイドバー・プレイヤーの同期・パーティー作成のボタン）は `main.ts` で、読み込んだ時点で
 * 動き出す。rspack の `output.asyncChunks: false` で、この import は同じファイルの中で解決される。
 */
void loadServiceEnabled("dmm-tv").then((enabled) => {
  if (enabled) void import("./main");
});
