/**
 * 常設ルームの REST API（`/api/v1/fixed-rooms`）。失敗（通信 · 4xx · 5xx · 想定外の形）は例外にせず、
 * 値で返して呼び出し側の UI を壊さない。
 *
 * ここの関数で backend を直接叩くのは host_permissions を持つポップアップ · 設定タブ · background だけ。
 * 動画のページの content script（サイドバー）は background 経由の `request*` を使う（公開ページの
 * content script からの fetch は CORS と Local Network Access で止まる）。ロビーの content script
 * （`content/version`）は backend と同じオリジンなので、生成されたクライアントを直接使う。
 *
 * 通信の形（snake_case の項目 · 状態コード）はここで閉じ、呼び出し側には `domain/fixedRooms.ts` の型と
 * 成否だけを返す。
 */
import type { FixedRoomTarget } from "@/application/RoomSession";
import {
  type CreateFixedRoomResult,
  type FixedRoomOption,
  orderFixedRooms,
} from "@/domain/fixedRooms";
import { isStreamingService } from "@/domain/settings";
import {
  fixedRoomBookmarkDelete,
  fixedRoomCodeCreate,
  fixedRoomCreate,
  fixedRoomDelete,
  fixedRoomHistoryDelete,
  fixedRoomList,
  fixedRoomUpdate,
} from "@/infrastructure/api/generated/d-party";
import type { FixedRoom } from "@/infrastructure/api/generated/model";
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

/** 一覧を待つ上限。応答の無い backend で、一覧の読み込みを終わらないままにしない（取れなかった、にする）。 */
const LIST_TIMEOUT_MS = 10_000;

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
    // 一覧は 1 つのリソース。コードを渡さなければ鍵のオーナーのもの、渡せばそのコードのもの。
    const signal = AbortSignal.timeout(LIST_TIMEOUT_MS);
    const [owned, looked] = await Promise.all([
      key ? fixedRoomList(undefined, { ...ownerHeaders(key), signal }) : null,
      visited.length > 0
        ? fixedRoomList({ code: visited.map((row) => row.code) }, { signal })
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

/** 名前 · アイコン · 読み込める人のうち、渡したものを変える。 */
export function updateFixedRoom(
  code: string,
  change: { name?: string; icon?: string; loadByOwnerOnly?: boolean },
): Promise<boolean> {
  const { loadByOwnerOnly, ...rest } = change;
  const body = {
    ...rest,
    ...(loadByOwnerOnly === undefined
      ? {}
      : { load_by_owner_only: loadByOwnerOnly }),
  };
  return asOwner((init) => fixedRoomUpdate(code, body, init), 200);
}

/** 新しいコード（共有 URL）を発行する。前の URL は使えなくなる。 */
export function reissueFixedRoomCode(code: string): Promise<boolean> {
  return asOwner((init) => fixedRoomCodeCreate(code, init), 201);
}

export function deleteFixedRoom(code: string): Promise<boolean> {
  return asOwner((init) => fixedRoomDelete(code, init), 204);
}

/** しおりを外す（何も読み込まれていない状態へ戻す。履歴は残る）。 */
export function clearFixedRoomBookmark(code: string): Promise<boolean> {
  return asOwner((init) => fixedRoomBookmarkDelete(code, init), 204);
}

/** 見た話の履歴を消す（しおりは残る）。 */
export function clearFixedRoomHistory(code: string): Promise<boolean> {
  return asOwner((init) => fixedRoomHistoryDelete(code, init), 204);
}

/**
 * `option` の常設ルームへ読み込むときに `create` へ付けるもの。オーナーの鍵は、自分がオーナーの
 * 常設ルームのときだけ付ける（ほかの人の常設ルームへは送らない）。
 */
export async function loadTargetFor(
  option: FixedRoomOption,
): Promise<FixedRoomTarget> {
  const ownerKey = option.owned ? await readOwnerKey() : null;
  return { code: option.code, ...(ownerKey ? { ownerKey } : {}) };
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
