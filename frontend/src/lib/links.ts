export const CHROME_WEBSTORE_URL =
  "https://chromewebstore.google.com/detail/d-party/ibmlcfpijglpfbfgaleaeooebgdgcbpc?hl=ja";

export const GOOGLE_CHROME_URL = "https://www.google.com/intl/ja_jp/chrome/";

export const MICROSOFT_EDGE_URL = "https://www.microsoft.com/ja-jp/edge";

export const D_ANIME_STORE_URL = "https://animestore.docomo.ne.jp/animestore/";

export const DMM_TV_URL = "https://tv.dmm.com/vod/";

export const GITHUB_ORG_URL = "https://github.com/d-party";

export const GITHUB_REPO_URL = `${GITHUB_ORG_URL}/d-party`;

export const GITHUB_RELEASES_URL = `${GITHUB_REPO_URL}/releases`;

export const GITHUB_ISSUES_URL = `${GITHUB_REPO_URL}/issues`;

export const GITHUB_SPONSORS_URL = "https://github.com/sponsors/d-party";

/**
 * Amazon のほしい物リスト（寄付のページ `/donate`）。まだ用意していないので `null`。`null` の間、
 * 寄付のページはカードを「準備中」として押せない形で出す。用意できたら URL を入れるだけでよい。
 */
export const AMAZON_WISHLIST_URL: string | null = null;

export const FEEDBACK_FORM_URL = "https://forms.gle/kKPbAPGY96rbaKgK8";

/**
 * ロビーを持つ動画配信サービス。backend の `Room.service`（REST API の値）と同じで、id で開く
 * ロビーのパスの先頭（`/<service>/lobby/<roomId>`）でもある。
 */
export type LobbyService = "anime-store" | "dmm-tv";

/** 利用者に見せるサービス名。 */
export const LOBBY_SERVICE_NAME: Record<LobbyService, string> = {
  "anime-store": "dアニメストア",
  "dmm-tv": "DMM TV",
};

/** タイマー画面（`?timer=true`）を持つサービス。DMM TV のタイマー画面はまだ無い。 */
export const LOBBY_HAS_TIMER: Record<LobbyService, boolean> = {
  "anime-store": true,
  "dmm-tv": false,
};

/**
 * ロビーの開き方。URL はどちらも同じルームへ着く。
 *
 * - `code`: `/room?code=<code>`。共有 URL に載せる短いコードで開く。
 * - `roomId` と `service`: `/<service>/lobby/<roomId>`。ルームの id（UUID）で開く。`/room` に
 *   対応する前の拡張機能はこのパスでしか動かない（manifest の対象）ので、残している。
 */
export type RoomLink =
  { code: string } | { roomId: string; service: LobbyService };

/** ルームのコードで開くロビー。 */
export const ROOM_PATH = "/room";

/** コードで開くロビーの OGP 画像（`app/room/og-image/route.tsx`）。 */
export function roomOgImagePath(code: string): string {
  return `${ROOM_PATH}/og-image?${new URLSearchParams({ code }).toString()}`;
}

export function lobbyPath(
  roomId: string,
  service: LobbyService = "anime-store",
): string {
  return `/${service}/lobby/${roomId}`;
}

/** `link` のロビーのパス。`params` はクエリに足す。 */
export function roomLinkPath(
  link: RoomLink,
  params: Record<string, string> = {},
): string {
  const query = new URLSearchParams(
    "code" in link ? { code: link.code, ...params } : params,
  ).toString();
  const path =
    "code" in link ? ROOM_PATH : lobbyPath(link.roomId, link.service);
  return query ? `${path}?${query}` : path;
}

/**
 * 古い版（そのサービスに対応する前）の拡張機能を見分ける確認ページ。古い版の manifest が対象に
 * する `/anime-store/lobby/*` の下に置いてある。パスを変えない。
 */
export const LEGACY_PROBE_PATH = "/anime-store/lobby/probe";

export function legacyProbePath(roomId: string, service: LobbyService): string {
  const query = new URLSearchParams({ service, room: roomId });
  return `${LEGACY_PROBE_PATH}?${query.toString()}`;
}

/** タイマー画面。`popup` は `openTimerPopup` が開く小窓用。 */
export function timerPath(link: RoomLink, { popup = false } = {}): string {
  return roomLinkPath(link, {
    timer: "true",
    ...(popup ? { popup: "1" } : {}),
  });
}
