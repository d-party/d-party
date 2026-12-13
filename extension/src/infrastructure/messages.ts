/**
 * content script ↔ background のメッセージ。公開ページの content script から
 * localhost への fetch は Local Network Access で止まるので、background に任せる。
 */

import type { Announcement } from "@/domain/announcement";
import type {
  CreateFixedRoomResult,
  FixedRoomOption,
} from "@/domain/fixedRooms";

export interface HealthCheckRequest {
  type: "healthCheck";
}

/** `ok` は backend が 200 を返したか。 */
export interface HealthCheckResponse {
  ok: boolean;
}

export interface VersionCheckRequest {
  type: "versionCheck";
}

/**
 * `updateRequired` は、backend がこの版の拡張機能を受け付けない（`is_possible: false`）と
 * 答えたか。確かめられなかったとき（通信の失敗 · backend の設定の誤りの 406）は false。
 */
export interface VersionCheckResponse {
  updateRequired: boolean;
}

export interface AnnouncementsRequest {
  type: "announcements";
}

/** 配信中のアナウンス。取得に失敗したときは空の配列。 */
export interface AnnouncementsResponse {
  announcements: Announcement[];
}

/**
 * DMM TV の再生ページで、ページ自身のルーター（Next.js の `window.next.router`）で別の URL へ
 * 移る。ページを読み込み直さないので WebSocket の接続とホストの権限が保たれる。content script
 * からはページの世界（MAIN world）に触れないので、background が `chrome.scripting` で呼ぶ。
 */
export interface SpaNavigateRequest {
  type: "spaNavigate";
  /** 同じオリジンのパスとクエリ（`/vod/playback/on-demand/?season=…&content=…`）。 */
  url: string;
}

/** `ok` はルーターが見つかって遷移を始めたか。 */
export interface SpaNavigateResponse {
  ok: boolean;
}

/**
 * DMM TV の再生ページに入ったので、本体（`js/content-dmm-player.js`）を送り主のタブに入れてもらう。
 * サイドバーやリアクションの素材で大きいので、DMM TV のほかのページでは読まない。
 */
export interface InjectDmmPlayerRequest {
  type: "injectDmmPlayer";
}

/** 常設ルームの読み込み先の一覧（自分がオーナーのものと、入ったことのあるもの）。 */
export interface FixedRoomsRequest {
  type: "fixedRooms";
}

/** 取れなかったときは `options` が null。 */
export interface FixedRoomsResponse {
  options: FixedRoomOption[] | null;
}

/** 常設ルームを作る（オーナーの鍵がまだ無ければ作る）。 */
export interface FixedRoomCreateRequest {
  type: "fixedRoomCreate";
  name: string;
  /** react-icons のキー。 */
  icon: string;
}

export interface FixedRoomCreateResponse {
  result: CreateFixedRoomResult;
}
