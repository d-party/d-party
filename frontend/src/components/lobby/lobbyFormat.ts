import { LOBBY_SERVICE_NAME, type LobbyService } from "@/lib/links";

const TIME_FORMAT = new Intl.DateTimeFormat("ja-JP", {
  // サーバーとブラウザで同じ文字にする（hydrate で食い違わないように）。
  timeZone: "Asia/Tokyo",
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

/** 時刻を `12/17 21:05` の形に（読めない値は空）。 */
export function formatTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : TIME_FORMAT.format(date);
}

/** サービスの名前。知らないサービス（backend が先に増えた）は、届いた値のまま出す。 */
export function serviceName(service: LobbyService): string {
  return LOBBY_SERVICE_NAME[service] ?? service;
}
