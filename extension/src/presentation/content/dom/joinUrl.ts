import type { RoomMove } from "@/domain/fixedRooms";

/** dアニメストアのオリジン。`anime.dmkt-sp.jp` はここへ転送されるので、こちらで開く。 */
const ANIME_STORE_ORIGIN = "https://animestore.docomo.ne.jp";
const DMM_TV_ORIGIN = "https://tv.dmm.com";

/**
 * 固定ルームの新しい集まりへ入る再生ページの URL（`party=join&room_id=` 付き）。サービスが
 * 変わることもあるので、今いるページのオリジンではなく、そのサービスのオリジンで組む。
 * backend の `api/views.py` の `_anime_store_player_url` · `_dmm_tv_player_url` と同じ形。
 */
export function joinUrlFor(move: RoomMove): string {
  if (move.service === "dmm-tv") {
    const slash = move.partId.indexOf("/");
    const season = slash >= 0 ? move.partId.slice(0, slash) : "";
    const content = slash >= 0 ? move.partId.slice(slash + 1) : move.partId;
    const url = new URL("/vod/playback/on-demand/", DMM_TV_ORIGIN);
    url.searchParams.set("content", content);
    url.searchParams.set("party", "join");
    url.searchParams.set("room_id", move.roomId);
    if (season) url.searchParams.set("season", season);
    return url.href;
  }
  const url = new URL("/animestore/sc_d_pc", ANIME_STORE_ORIGIN);
  url.searchParams.set("partId", move.partId);
  url.searchParams.set("party", "join");
  url.searchParams.set("room_id", move.roomId);
  return url.href;
}
