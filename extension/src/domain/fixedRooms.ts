/**
 * 常設ルーム。ずっと同じ共有 URL（`/room?code=<12 文字>`）で集まれ、作品を差し替えられるルーム。
 *
 * 1 回ごとの集まりは今までどおりのルームで、常設ルームはそれを結び付ける（backend の
 * `streamer/fixed_rooms.py`）。サイドバーの「常設ルームに読み込む」で、今の話を常設ルームの
 * 新しい集まりにする。続いていた前の集まりにいた人は、新しい集まりへ移る（`room_moved`）。
 *
 * オーナーは、拡張機能が作る匿名の鍵（`chrome.storage.sync`）を持っている人。Chrome の同期を
 * 有効にしていれば、同じ Google アカウントの別の端末でも同じオーナーになる。
 */

import type { StreamingService } from "./settings";

/** `empty`: 何も読み込まれていない。`idle`: 誰もいない（しおりがある）。`live`: 集まりが続いている。 */
export type FixedRoomState = "empty" | "idle" | "live";

/** 読み込み先として出す常設ルーム（サイドバー · 設定の一覧）。 */
export interface FixedRoomOption {
  code: string;
  name: string;
  /** アイコン（react-icons のキー）。空 · 知らないキーは既定の絵で出す。 */
  icon: string;
  state: FixedRoomState;
  /** 集まりにいる人数（`live` でなければ 0）。 */
  members: number;
  loadByOwnerOnly: boolean;
  /** しおり（`live` では今見ている話、`idle` では前回の話）。`empty` では null。 */
  bookmark: { title: string; service: StreamingService } | null;
  /** 自分がオーナーか（この端末が鍵を持っている）。 */
  owned: boolean;
  /** 最後に入った · 読み込んだ時刻（ms）。覚えていなければ 0。 */
  visitedAt: number;
}

/** 常設ルームを作った結果。 */
export type CreateFixedRoomResult =
  | { ok: true; room: FixedRoomOption }
  /** `limit`: もう作れない（5 つまで）。`invalid`: 名前が使えない。`failed`: 通信の失敗など。 */
  | { ok: false; reason: "limit" | "invalid" | "failed" };

/**
 * 常設ルームの一覧を取る · 作る口。UI（サイドバー · ポップアップ · 設定タブ）はこれだけを知り、
 * backend へのつなぎ方（直接か、background 経由か）は渡す側が決める。Storybook では見本に差し替える。
 */
export interface FixedRoomSource {
  /** 読み込み先の一覧。取れなければ null。 */
  load: () => Promise<FixedRoomOption[] | null>;
  /** `icon` は react-icons のキー。 */
  create: (name: string, icon: string) => Promise<CreateFixedRoomResult>;
}

/**
 * 入ったことのある常設ルーム（`chrome.storage.sync` に覚えておく）。覚えるのはコードと時刻だけで、
 * 名前や今の状態は一覧を出すときに backend から引く。
 */
export interface VisitedFixedRoom {
  code: string;
  /** 最後に入った · 読み込んだ · ロビーを開いた時刻（ms）。 */
  at: number;
}

/** 覚えておく常設ルームの数（同期のストレージは 1 項目 8 KB まで）。 */
export const MAX_VISITED_FIXED_ROOMS = 10;

/** 1 つの鍵（オーナー）が持てる常設ルームの数（backend の `MAX_FIXED_ROOMS_PER_OWNER`）。 */
export const MAX_OWNED_FIXED_ROOMS = 5;

/** 名前の長さの上限（backend の `FIXED_ROOM_NAME_MAX_LENGTH`）。 */
export const FIXED_ROOM_NAME_MAX_LENGTH = 30;

const FIXED_ROOM_CODE_PATTERN = /^[0-9A-Za-z]{12}$/;

/** 常設ルームのコードの形か（ルームのコードは 11 文字、常設ルームは 12 文字）。 */
export function isFixedRoomCode(value: unknown): value is string {
  return typeof value === "string" && FIXED_ROOM_CODE_PATTERN.test(value);
}

/** 読めない行を捨てて、覚えている一覧として読む（ほかの項目が付いた行は、コードと時刻だけを読む）。 */
export function readVisited(value: unknown): VisitedFixedRoom[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(
      (row): row is VisitedFixedRoom =>
        typeof row === "object" &&
        row !== null &&
        isFixedRoomCode((row as VisitedFixedRoom).code) &&
        Number.isFinite((row as VisitedFixedRoom).at),
    )
    .map(({ code, at }) => ({ code, at }))
    .slice(0, MAX_VISITED_FIXED_ROOMS);
}

/** `code` の常設ルームに入った（読み込んだ · ロビーを開いた）ことを、一覧の先頭に覚える。 */
export function rememberVisit(
  visited: readonly VisitedFixedRoom[],
  code: string,
  at: number,
): VisitedFixedRoom[] {
  return [{ code, at }, ...visited.filter((row) => row.code !== code)].slice(
    0,
    MAX_VISITED_FIXED_ROOMS,
  );
}

export function forgetVisit(
  visited: readonly VisitedFixedRoom[],
  code: string,
): VisitedFixedRoom[] {
  return visited.filter((row) => row.code !== code);
}

/**
 * 一覧に出す順。最後に使った順（覚えていなければ後ろ）で、同じならオーナーのものを先に、
 * それも同じなら名前の順。ロビーから作品を選びに来た人は、そのロビーの常設ルームが先頭に来る。
 */
export function orderFixedRooms(
  options: readonly FixedRoomOption[],
): FixedRoomOption[] {
  return [...options].sort(
    (a, b) =>
      b.visitedAt - a.visitedAt ||
      Number(b.owned) - Number(a.owned) ||
      a.name.localeCompare(b.name, "ja"),
  );
}

/** 読み込めるか（オーナーだけが読み込める常設ルームは、オーナーでなければ読み込めない）。 */
export function canLoad(option: FixedRoomOption): boolean {
  return !option.loadByOwnerOnly || option.owned;
}

/** 読み込むと、見ている人を移動させる（確かめてから読み込む）。 */
export function replacesWatchers(option: FixedRoomOption): boolean {
  return option.state === "live" && option.members > 0;
}

/**
 * 一覧に出す今の状態の文言と、見ている人がいるか（緑の点）。「続きから」で始まったばかりの集まりは、
 * 続いていてもまだ誰もいないことがある。
 */
export function describeFixedRoom(option: FixedRoomOption): {
  text: string;
  watching: boolean;
} {
  const title = option.bookmark?.title;
  switch (option.state) {
    case "live":
      return {
        text: `${option.members > 0 ? `${option.members}人が視聴中` : "まだ誰もいません"}${title ? `：${title}` : ""}`,
        watching: option.members > 0,
      };
    case "idle":
      return {
        text: title ? `前回：${title}` : "誰もいません",
        watching: false,
      };
    case "empty":
      return { text: "何も読み込まれていません", watching: false };
  }
}

/** 常設ルームの集まりが移った先（`room_moved`）。 */
export interface RoomMove {
  service: StreamingService;
  partId: string;
  roomId: string;
}

/** 名前が使えないときの文言。 */
export const FIXED_ROOM_NAME_ERROR = `名前は 1〜${FIXED_ROOM_NAME_MAX_LENGTH} 文字で、改行などは使えません。`;

/** 作れなかったときの文言。 */
export const FIXED_ROOM_CREATE_ERRORS: Record<
  Exclude<CreateFixedRoomResult, { ok: true }>["reason"],
  string
> = {
  limit: `常設ルームは ${MAX_OWNED_FIXED_ROOMS} つまで作れます。使わないものは、設定タブの「常設ルーム」で削除できます。`,
  invalid: FIXED_ROOM_NAME_ERROR,
  failed: "作れませんでした。時間をおいてもう一度お試しください。",
};

/** 名前を作る前に確かめる。前後の空白を除いて 1〜30 文字で、改行などを含まない。 */
export function cleanFixedRoomName(value: string): string | null {
  const name = value.normalize("NFC").trim();
  // backend（Python の len）と同じく、コードポイントで数える。
  const length = [...name].length;
  if (length === 0 || length > FIXED_ROOM_NAME_MAX_LENGTH) return null;
  // 制御文字 · 書式文字（向きを変える文字など）· 組になっていないサロゲート（backend は DB に書けない）。
  // backend の `clean_name` と同じ。
  return /[\p{Cc}\p{Cf}\p{Cs}]/u.test(name) ? null : name;
}
