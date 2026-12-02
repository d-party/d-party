/** DMM TV の再生ページ。`?season=..&content=..` で再生する話が決まる。 */
export const PLAYBACK_PATH = "/vod/playback/on-demand/";

/** 作品ページ（作品の詳細とエピソードの一覧）。 */
export const DETAIL_PATH = "/vod/detail";

export function isPlaybackPath(): boolean {
  return window.location.pathname.startsWith(PLAYBACK_PATH);
}

export function isDetailPath(): boolean {
  return window.location.pathname.startsWith(DETAIL_PATH);
}
