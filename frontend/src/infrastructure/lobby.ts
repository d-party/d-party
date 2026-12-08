import {
  roomByCode,
  roomById,
} from "@/infrastructure/api/generated/d-party";
import type { Room } from "@/infrastructure/api/generated/model";
import type { RoomLink } from "@/lib/links";

export type { Room };

/** Same shape Django's `<uuid:room_id>` converter accepts. */
const ROOM_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** ルームのコードの形（backend の `streamer/codes.py`。base62 の 11 文字）。 */
const ROOM_CODE_PATTERN = /^[0-9A-Za-z]{11}$/;

export function isRoomId(value: string): boolean {
  return ROOM_ID_PATTERN.test(value);
}

type RequestOptions = Parameters<typeof roomById>[1];

/**
 * `link` のルーム（視聴ページの URL · タイトル · サービス）。無いルーム · 終了したルーム ·
 * 応答が無いときは `null`（例外は投げない）。
 *
 * - コードで開くロビー: `GET /api/v1/rooms?code=<code>`
 * - id で開くロビー: `GET /api/v1/rooms/{room_id}`。別のサービスのルームは無いものとして扱う
 *   （そのパスで動く拡張機能は、パスのサービスの再生ページでしか入室できない）。
 */
export async function resolveRoom(
  link: RoomLink,
  options?: RequestOptions,
): Promise<Room | null> {
  try {
    if ("code" in link) {
      if (!ROOM_CODE_PATTERN.test(link.code)) return null;
      const res = await roomByCode({ code: link.code }, options);
      return res.status === 200 ? res.data : null;
    }
    // The id is interpolated into a server-side request path as is, so `../` in
    // it would reach other paths on the internal backend origin.
    if (!isRoomId(link.roomId)) return null;
    const res = await roomById(link.roomId, options);
    return res.status === 200 && res.data.service === link.service
      ? res.data
      : null;
  } catch {
    return null;
  }
}

/**
 * The room for the lobby's metadata and OG image, fetched on the server. An
 * unknown room or a failing backend gives `null`.
 */
export function resolveRoomForMetadata(link: RoomLink): Promise<Room | null> {
  return resolveRoom(link, {
    next: { revalidate: 600 },
    // generateMetadata awaits this, so a hanging backend would block the page.
    signal: AbortSignal.timeout(1500),
  });
}
