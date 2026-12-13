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

/**
 * `season/content` の part_id から再生ページの URL を組む。`extra` はクエリに足す。`origin` を省くと
 * 今いるページのオリジン（DMM TV の中での移動）。backend の `api/views.py` の `_dmm_tv_player_url` と同じ形。
 */
export function playbackUrl(
  partId: string,
  extra: Record<string, string> = {},
  origin: string = window.location.origin,
): string {
  const slash = partId.indexOf("/");
  const season = slash >= 0 ? partId.slice(0, slash) : "";
  const content = slash >= 0 ? partId.slice(slash + 1) : partId;
  const url = new URL(PLAYBACK_PATH, origin);
  if (season) url.searchParams.set("season", season);
  if (content) url.searchParams.set("content", content);
  for (const [key, value] of Object.entries(extra)) {
    url.searchParams.set(key, value);
  }
  return url.href;
}
