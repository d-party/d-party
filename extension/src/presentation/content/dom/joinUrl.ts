import type { RoomMove } from "@/domain/fixedRooms";

import { playbackUrl } from "../dmm/paths";

/** dアニメストアのオリジン（旧ドメインの `anime.dmkt-sp.jp` は名前が引けない。以前は 301 でここへ転送されていた）。 */
const ANIME_STORE_ORIGIN = "https://animestore.docomo.ne.jp";
const DMM_TV_ORIGIN = "https://tv.dmm.com";

/**
 * 常設ルームの新しい集まりへ入る再生ページの URL（`party=join&room_id=` 付き）。サービスが
 * 変わることもあるので、今いるページのオリジンではなく、そのサービスのオリジンで組む。
 * backend の `api/views.py` の `_anime_store_player_url` · `_dmm_tv_player_url` と同じ形。
 */
export function joinUrlFor(move: RoomMove): string {
  const join = { party: "join", room_id: move.roomId };
  if (move.service === "dmm-tv") {
    return playbackUrl(move.partId, join, DMM_TV_ORIGIN);
  }
  const url = new URL("/animestore/sc_d_pc", ANIME_STORE_ORIGIN);
  url.searchParams.set("partId", move.partId);
  for (const [key, value] of Object.entries(join)) {
    url.searchParams.set(key, value);
  }
  return url.href;
}

/**
 * 常設ルームの集まりが移った先（別の作品が読み込まれた）へ移る。サービスが変わることもあるので、
 * ページを読み込み直す。
 */
export function moveToRoom(move: RoomMove): void {
  window.location.assign(joinUrlFor(move));
}
