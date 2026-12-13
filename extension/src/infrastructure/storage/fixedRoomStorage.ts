/**
 * 常設ルームのために `chrome.storage.sync` に持つもの。
 *
 * - オーナーの鍵（`fixed_room_owner_key`）: 32 バイトの乱数の base64url。初めて常設ルームを作るときに
 *   作る。backend はこの SHA-256 だけを持ち、鍵を知っていることでオーナーと見分ける。同期を有効に
 *   していれば、同じ Google アカウントの別の端末にも届く（そこでも同じオーナーになる）。
 *   鍵を失うと（同期をせずに拡張機能を消した）、常設ルームは URL で使い続けられるが、管理はできなくなる。
 * - 入ったことのある常設ルーム（`fixed_rooms_visited`）: 読み込み先の一覧に出す。10 件まで。
 *
 * どちらもキーの名前を変えない（利用者の値がそこにある）。
 */
import {
  type VisitedFixedRoom,
  forgetVisit,
  readVisited,
  rememberVisit,
} from "@/domain/fixedRooms";
import type { FixedRoomRef } from "@/domain/protocol";

import { onSyncKeysChanged } from "./onSyncKeysChanged";

const OWNER_KEY = "fixed_room_owner_key";
const VISITED_KEY = "fixed_rooms_visited";

const OWNER_KEY_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** オーナーの鍵。まだ作っていなければ null（作らない）。 */
export async function readOwnerKey(): Promise<string | null> {
  try {
    const stored = await chrome.storage.sync.get(OWNER_KEY);
    const key: unknown = stored[OWNER_KEY];
    return typeof key === "string" && OWNER_KEY_PATTERN.test(key) ? key : null;
  } catch {
    return null;
  }
}

/** オーナーの鍵。まだ無ければ作って保存する（常設ルームを作るときに呼ぶ）。 */
export async function ensureOwnerKey(): Promise<string> {
  const existing = await readOwnerKey();
  if (existing) return existing;
  const key = newOwnerKey();
  await chrome.storage.sync.set({ [OWNER_KEY]: key });
  return key;
}

function newOwnerKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

export async function readVisitedFixedRooms(): Promise<VisitedFixedRoom[]> {
  try {
    const stored = await chrome.storage.sync.get(VISITED_KEY);
    return readVisited(stored[VISITED_KEY]);
  } catch {
    return [];
  }
}

/** 入った · 読み込んだ · ロビーを開いた常設ルームを覚える。書けなくても止めない。 */
export async function rememberFixedRoom(
  ref: Pick<FixedRoomRef, "code" | "name">,
): Promise<void> {
  try {
    const visited = await readVisitedFixedRooms();
    await chrome.storage.sync.set({
      [VISITED_KEY]: rememberVisit(visited, ref, Date.now()),
    });
  } catch {
    // 拡張機能を読み込み直した後の古い content script など。覚えられないだけ。
  }
}

export async function forgetFixedRoom(code: string): Promise<void> {
  const visited = await readVisitedFixedRooms();
  await chrome.storage.sync.set({ [VISITED_KEY]: forgetVisit(visited, code) });
}

/** 鍵か覚えている一覧が変わったら `reload` を呼ぶ（別の端末 · 別のタブで変えたとき）。 */
export function onFixedRoomStorageChanged(
  reload: () => Promise<void>,
): () => void {
  return onSyncKeysChanged([OWNER_KEY, VISITED_KEY], reload);
}
