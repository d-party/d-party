import { loadServiceEnabled } from "../dom/serviceEnabled";

/**
 * dアニメストアのプレイヤー（sc_d_pc）の入口。設定の「dアニメストアで有効にする」がオフなら
 * 何も起動しない。本体（サイドバー・プレイヤーの同期）は `main.ts` で、読み込んだ時点で動き出す。
 * rspack の `output.asyncChunks: false` で、この import は同じファイルの中で解決される。
 */
void loadServiceEnabled("anime-store").then((enabled) => {
  if (enabled) void import("./main");
});
