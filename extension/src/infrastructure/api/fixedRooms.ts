/**
 * 常設ルームの REST API（`/api/v1/fixed-rooms`）。失敗（通信 · 4xx · 5xx · 想定外の形）は例外にせず、
 * 値で返して呼び出し側の UI を壊さない。
 *
 * backend を直接叩くのは host_permissions を持つポップアップ · 設定タブ · background だけ。
 * content script（サイドバー）は background 経由の `request*` を使う（公開ページの content script からの
 * fetch は CORS と Local Network Access で止まる）。
 */
import {
  type CreateFixedRoomResult,
  type FixedRoomOption,
  isStreamingService,
  orderFixedRooms,
} from "@/domain/fixedRooms";
import {
  fixedRoomClearHistory,
  fixedRoomCreate,
  fixedRoomDelete,
  fixedRoomRotate,
  fixedRoomUpdate,
  fixedRoomsByCodes,
  fixedRoomsOwned,
} from "@/infrastructure/api/generated/d-party";
import type {
  FixedRoom,
  PatchedFixedRoomUpdateRequest,
} from "@/infrastructure/api/generated/model";
import type {
  FixedRoomCreateRequest,
  FixedRoomCreateResponse,
  FixedRoomsRequest,
  FixedRoomsResponse,
} from "@/infrastructure/messages";
import {
  ensureOwnerKey,
  readOwnerKey,
  readVisitedFixedRooms,
} from "@/infrastructure/storage/fixedRoomStorage";

/** backend が鍵を受け取るヘッダー（`api/fixed_room_views.py` の `OWNER_KEY_HEADER`）。 */
const OWNER_KEY_HEADER = "X-Owner-Key";

const ownerHeaders = (key: string): RequestInit => ({
  headers: { [OWNER_KEY_HEADER]: key },
});

function toOption(
  room: FixedRoom,
  owned: boolean,
  visitedAt: number,
): FixedRoomOption | null {
  if (typeof room?.code !== "string" || typeof room.name !== "string") {
    return null;
  }
  const bookmark =
    room.bookmark && isStreamingService(room.bookmark.service)
      ? { title: room.bookmark.title, service: room.bookmark.service }
      : null;
  return {
    code: room.code,
    name: room.name,
    icon: typeof room.icon === "string" ? room.icon : "",
    // 知らない状態（backend が先に増えた）は、誰もいないものとして出す。
    state:
      room.state === "live" || room.state === "empty" ? room.state : "idle",
    members: Number.isInteger(room.members) ? room.members : 0,
    loadByOwnerOnly: room.load_by_owner_only === true,
    bookmark,
    owned,
    visitedAt,
  };
}

/**
 * 読み込み先の一覧（自分がオーナーの常設ルームと、入ったことのある常設ルーム）。取れなければ
 * null。覚えていた常設ルームが消えていたら（削除 · URL の作り直し）、一覧には出さない。
 */
export async function fetchFixedRoomOptions(): Promise<
  FixedRoomOption[] | null
> {
  try {
    const [key, visited] = await Promise.all([
      readOwnerKey(),
      readVisitedFixedRooms(),
    ]);
    const visitedAt = new Map(visited.map((row) => [row.code, row.at]));
    const [owned, looked] = await Promise.all([
      key ? fixedRoomsOwned(ownerHeaders(key)) : null,
      visited.length > 0
        ? fixedRoomsByCodes({ code: visited.map((row) => row.code) })
        : null,
    ]);
    if (owned && owned.status !== 200) return null;
    if (looked && looked.status !== 200) return null;
    const ownedRooms = owned?.status === 200 ? owned.data.data : [];
    const lookedRooms = looked?.status === 200 ? looked.data.data : [];
    const ownedCodes = new Set(ownedRooms.map((room) => room.code));
    const options = [
      ...ownedRooms.map((room) =>
        toOption(room, true, visitedAt.get(room.code) ?? 0),
      ),
      ...lookedRooms
        .filter((room) => !ownedCodes.has(room.code))
        .map((room) => toOption(room, false, visitedAt.get(room.code) ?? 0)),
    ].filter((option): option is FixedRoomOption => option !== null);
    return orderFixedRooms(options);
  } catch {
    return null;
  }
}

/** 常設ルームを作る。鍵がまだ無ければ、ここで作る。 */
export async function createFixedRoom(
  name: string,
  icon: string,
): Promise<CreateFixedRoomResult> {
  try {
    const key = await ensureOwnerKey();
    const response = await fixedRoomCreate({ name, icon }, ownerHeaders(key));
    if (response.status === 201) {
      const room = toOption(response.data, true, Date.now());
      return room ? { ok: true, room } : { ok: false, reason: "failed" };
    }
    if (response.status === 409) return { ok: false, reason: "limit" };
    if (response.status === 400) return { ok: false, reason: "invalid" };
    return { ok: false, reason: "failed" };
  } catch {
    return { ok: false, reason: "failed" };
  }
}

/** オーナーの操作。成功したら true。 */
async function asOwner(
  run: (init: RequestInit) => Promise<{ status: number }>,
  ok: number,
): Promise<boolean> {
  try {
    const key = await readOwnerKey();
    if (!key) return false;
    return (await run(ownerHeaders(key))).status === ok;
  } catch {
    return false;
  }
}

export function updateFixedRoom(
  code: string,
  change: PatchedFixedRoomUpdateRequest,
): Promise<boolean> {
  return asOwner((init) => fixedRoomUpdate(code, change, init), 200);
}

export function rotateFixedRoom(code: string): Promise<boolean> {
  return asOwner((init) => fixedRoomRotate(code, init), 200);
}

export function deleteFixedRoom(code: string): Promise<boolean> {
  return asOwner((init) => fixedRoomDelete(code, init), 204);
}

export function clearFixedRoomHistory(code: string): Promise<boolean> {
  return asOwner((init) => fixedRoomClearHistory(code, init), 204);
}

// --- content script から（background 経由） ---------------------------------------------

export async function requestFixedRoomOptions(): Promise<
  FixedRoomOption[] | null
> {
  const request: FixedRoomsRequest = { type: "fixedRooms" };
  try {
    const response = await chrome.runtime.sendMessage<
      FixedRoomsRequest,
      FixedRoomsResponse | undefined
    >(request);
    return response?.options ?? null;
  } catch {
    return null;
  }
}

export async function requestCreateFixedRoom(
  name: string,
  icon: string,
): Promise<CreateFixedRoomResult> {
  const request: FixedRoomCreateRequest = {
    type: "fixedRoomCreate",
    name,
    icon,
  };
  try {
    const response = await chrome.runtime.sendMessage<
      FixedRoomCreateRequest,
      FixedRoomCreateResponse | undefined
    >(request);
    return response?.result ?? { ok: false, reason: "failed" };
  } catch {
    return { ok: false, reason: "failed" };
  }
}
