import {
  fixedRoomByCode,
  fixedRoomHistoryList,
  fixedRoomSessionCreate,
  roomByCode,
  roomById,
} from "@/infrastructure/api/generated/d-party";
import type {
  FixedRoomDetail,
  FixedRoomHistoryEntry,
  FixedRoomHistoryPage,
  Room,
} from "@/infrastructure/api/generated/model";
import type { RoomLink } from "@/lib/links";

export type {
  FixedRoomDetail,
  FixedRoomHistoryEntry,
  FixedRoomHistoryPage,
  Room,
};

/** 視聴履歴の続きを待つ上限。応答の無い backend で、読み込み中のまま止めない。 */
const HISTORY_TIMEOUT_MS = 10_000;

/** Same shape Django's `<uuid:room_id>` converter accepts. */
const ROOM_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * 共有 URL のコードの形（backend の `streamer/codes.py`。base62 の 11 文字）。常設ルームは 12 文字で、
 * `GET /api/v1/rooms?code=` は続いている集まりのルームを返す。
 */
const ROOM_CODE_PATTERN = /^[0-9A-Za-z]{11,12}$/;

/** 常設ルームのコードの形（base62 の 12 文字）。 */
const FIXED_ROOM_CODE_PATTERN = /^[0-9A-Za-z]{12}$/;

/** 共有 URL のコードが常設ルームのものか（ルームのコードは 11 文字）。 */
export function isFixedRoomCode(code: string): boolean {
  return FIXED_ROOM_CODE_PATTERN.test(code);
}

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

/** `link` が常設ルームを指していれば、そのコード（共有 URL の形は同じで、コードの長さで見分ける）。 */
export function fixedRoomCodeOf(link: RoomLink): string | null {
  return "code" in link && isFixedRoomCode(link.code) ? link.code : null;
}

/** 常設ルームの今の状態。`error` は応答が無い · 想定外の応答（呼ぶ側は前の値のまま続ける）。 */
export type FixedRoomLoad =
  | { status: "found"; room: FixedRoomDetail }
  | { status: "missing" }
  | { status: "error" };

/** `code` の常設ルームの状態 · しおり · 履歴 · 続いている集まり（例外は投げない）。 */
export async function loadFixedRoom(
  code: string,
  options?: RequestOptions,
): Promise<FixedRoomLoad> {
  if (!isFixedRoomCode(code)) return { status: "missing" };
  try {
    const res = await fixedRoomByCode(code, options);
    if (res.status === 200) return { status: "found", room: res.data };
    return res.status === 404 ? { status: "missing" } : { status: "error" };
  } catch {
    return { status: "error" };
  }
}

/** ロビーの最初の表示のために、サーバーで引く（応答の無い backend でページを止めない）。 */
export function loadFixedRoomOnServer(code: string): Promise<FixedRoomLoad> {
  return loadFixedRoom(code, {
    cache: "no-store",
    signal: AbortSignal.timeout(1500),
  });
}

/** メタデータと OGP 画像のための常設ルーム（名前）。引けなければ `null`。 */
export async function resolveFixedRoomForMetadata(
  code: string,
): Promise<FixedRoomDetail | null> {
  const load = await loadFixedRoom(code, {
    next: { revalidate: 600 },
    signal: AbortSignal.timeout(1500),
  });
  return load.status === "found" ? load.room : null;
}

/**
 * 視聴履歴の続き（`cursor` の次から、新しい順に 100 件）。カーソルは常設ルームの `history_next_cursor` か、
 * 前のページの `next_cursor`。読めなければ `null`（例外は投げない）。
 */
export async function loadFixedRoomHistory(
  code: string,
  cursor: string,
): Promise<FixedRoomHistoryPage | null> {
  if (!isFixedRoomCode(code)) return null;
  try {
    const res = await fixedRoomHistoryList(
      code,
      { cursor },
      { signal: AbortSignal.timeout(HISTORY_TIMEOUT_MS) },
    );
    return res.status === 200 ? res.data : null;
  } catch {
    return null;
  }
}

/**
 * 「続きから見る」。しおりから集まりを始める（もう続いていればそれ）。始められなければ `null`
 * （常設ルームが無い · 何も読み込まれていない · 応答が無い）。
 */
export async function resumeFixedRoom(code: string): Promise<Room | null> {
  if (!isFixedRoomCode(code)) return null;
  try {
    // 始めたら 201、もう続いていれば 200。どちらも入る先の集まり。
    const res = await fixedRoomSessionCreate(code);
    return res.status === 200 || res.status === 201 ? res.data : null;
  } catch {
    return null;
  }
}
