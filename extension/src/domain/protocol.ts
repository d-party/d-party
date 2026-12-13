/**
 * WebSocket protocol. Mirrors the backend's `streamer/format.py` and consumer
 * actions; keep both in lock-step. Hand-written because OpenAPI cannot describe it.
 */

export interface User {
  user_id: string;
  user_name: string;
  /** react-icons (Font Awesome 6) のキー。 */
  user_icon?: string;
  is_host?: boolean;
}

/** Player state as reported by the extension (sent to the server). */
export interface PlayerOption {
  time: number;
  src: string | null;
  paused: boolean;
  rate: number;
  part_id: string;
}

/** Player state as received. The backend stringifies `paused` / `rate` (`"True"` / `"False"`). */
export interface SyncOption {
  time: number;
  src: string | null;
  paused: string;
  rate: string;
  part_id: string;
}

/**
 * ルームの再生状態（タイムライン）。サーバーが持ち、同期の基準になる。`at`（サーバー時刻 ms）の
 * 時点で `time`（秒）にいて、再生中の位置は `time + (サーバーの今 - at) / 1000 × rate`。
 * 状態が変わるたびに `rev` が増える。`rev` が手元より大きいものだけを当てる。
 */
export interface PlaybackState {
  rev: number;
  part_id: string;
  time: number;
  paused: boolean;
  rate: number;
  at: number;
}

/** 話を移す操作（dアニメストアの「次の話」など）。状態は変えず、同じ話にいる人へ配られる。 */
export const NAV_HINTS = [
  "next",
  "prev",
  "next_thumbnail",
  "prev_thumbnail",
] as const;
export type NavHint = (typeof NAV_HINTS)[number];

export function isNavHint(operation: string): operation is NavHint {
  return (NAV_HINTS as readonly string[]).includes(operation);
}

// Outgoing (client -> server). Each carries a `request_id`. The server knows the
// sender from the connection, so messages do not repeat the user.

export interface CreateRoomMessage {
  action: "create";
  user_name: string;
  user_icon: string;
  part_id: string;
  /** OGP 用の作品名。作成時に一度だけ送る。 */
  title: string;
  /**
   * 作った人のプレイヤーの状態。ルームのタイムラインはここから始まる（無ければ状態の無いルームになり、
   * ホストの次の操作か定期報告から始まる）。
   */
  option: PlayerOption;
  /** `option` を採った時刻の見積もり（サーバー時刻 ms）。分からなければ省く。 */
  at?: number;
  /**
   * 常設ルームに読み込むときだけ付ける（常設ルームのコード）。続いていた前の集まりにいた人へは
   * `room_moved` が届く。読み込めなければ `failed_load` が返り、接続が閉じる。
   */
  fixed_code?: string;
  /** オーナーだけが読み込める常設ルームへ読み込むときの、オーナーの鍵。 */
  owner_key?: string;
  request_id: number;
}

export interface JoinRoomMessage {
  action: "join";
  user_name: string;
  user_icon: string;
  room_id: string;
  /**
   * 切断から戻るときに付ける（create / join の応答で受け取った値）。サーバが覚えていれば
   * 同じ参加者（同じ user_id · ホストならホスト）として戻り、覚えていなければ新しい参加者になる。
   */
  resume_token?: string;
  request_id: number;
}

export interface VideoOperationMessage {
  action: "video_operation";
  operation: string;
  option: PlayerOption;
  /** タイマー画面がエピソードの切り替えに追従するために毎回送る。 */
  title?: string;
  /** 操作ごとの乱数。付けると、結果が `op_result` で自分にだけ返る。 */
  op_id?: string;
  /** 送った時点で当て終えていた再生状態の `rev`。無ければサーバーは 0（どの状態よりも古い）として読む。 */
  base_rev: number;
  /** `option` を採った時刻の見積もり（サーバー時刻 ms）。分からなければ省く。 */
  at?: number;
  /** `loaded` で話を移したとき、移る前にいた話。ルームの話と同じときだけ、ルームが移る。 */
  from_part_id?: string;
  request_id: number;
}

/** サーバー時刻と今の `rev` を聞く（時計の差の見積もりと、取りこぼしの検出）。 */
export interface PingMessage {
  action: "ping";
  /** 送った時刻（手元の時計）。`pong` でそのまま返る。 */
  client_time: number;
  request_id: number;
}

/** 今の再生状態を聞く。サーバーが本人へ `sync_response` で答える（ホストには聞かない）。 */
export interface SyncRequestMessage {
  action: "sync_request";
  request_id: number;
}

export interface OperationNotificationMessage {
  action: "operation_notification";
  operation: string;
  request_id: number;
}

export interface LeaveMessage {
  action: "leave";
  request_id: number;
}

export interface UserListRequestMessage {
  action: "user_list";
  request_id: number;
}

/** ホスト以外が送っても無視される。 */
export interface DeleteRoomMessage {
  action: "delete_room";
  request_id: number;
}

export interface ReactionMessage {
  action: "reaction";
  /** デフォルト名（`fav` 等）または エクストラ id（Noto コードポイント）。 */
  reaction_type: string;
  request_id: number;
}

export interface EffectMessage {
  action: "effect";
  /** `domain/effects.ts` の `EffectType`。 */
  effect_type: string;
  request_id: number;
}

/** ホスト以外が送っても無視される。 */
export interface UpdateSettingMessage {
  action: "update_setting";
  one_way: boolean;
  owner_leave_delete: boolean;
  disable_reaction: boolean;
  request_id: number;
}

export type OutgoingMessage =
  | CreateRoomMessage
  | JoinRoomMessage
  | VideoOperationMessage
  | PingMessage
  | SyncRequestMessage
  | OperationNotificationMessage
  | LeaveMessage
  | UserListRequestMessage
  | DeleteRoomMessage
  | ReactionMessage
  | EffectMessage
  | UpdateSettingMessage;

// Incoming (server -> client).

export interface VideoOperationEvent {
  action: "video_operation";
  room_id: string;
  operation: string;
  user: User;
  /** 届いた時点の位置（タイムラインを知らない受け手用）。この拡張機能は `state` を見る。 */
  option: SyncOption;
  title?: string;
  /** 送り主が付けた操作の id。 */
  op_id?: string;
  /** 操作を当てた後の再生状態。状態の無いルームへ配られた「次の話」などには付かない。 */
  state?: PlaybackState;
}

/** `op_id` を付けた `video_operation` の結果。送り主にだけ届く。 */
export interface OpResultEvent {
  action: "op_result";
  op_id: string;
  /** `applied`: 受け付けた（状態を変えた · 配った）。`noop`: 今の状態と同じ。`rejected`: 受け付けない。 */
  status: "applied" | "noop" | "rejected";
  /** `one_way` · `part_mismatch` · `not_host` · `stale` · `unknown_operation` · `no_state`。 */
  reason: string;
  state: PlaybackState | null;
}

export interface PongEvent {
  action: "pong";
  client_time: number;
  /** サーバー時刻（ms）。 */
  server_time: number;
  /** 今の再生状態の `rev`（状態の無いルームでは 0）。 */
  rev: number;
}

/** ルームを今の集まりにしている常設ルーム。 */
export interface FixedRoomRef {
  /** 常設ルームのコード（共有 URL に載せる。12 文字）。 */
  code: string;
  name: string;
  /** アイコン（react-icons のキー。`@d-party/ui/room-icons`）。知らないキーは既定の絵で出す。 */
  icon: string;
}

export interface CreateEvent {
  action: "create";
  room_id: string;
  /** 共有 URL（`/room?code=...`）に載せるコード。常設ルームの集まりでは常設ルームのコード。 */
  room_code: string;
  user: User;
  /** 本人にだけ届く、再接続用の値。対応していないサーバからは届かない。 */
  resume_token?: string;
  /** 今の再生状態と、サーバー時刻（ms）。 */
  state?: PlaybackState;
  server_time?: number;
  /** 常設ルームの集まりなら、その常設ルーム。 */
  fixed_room?: FixedRoomRef;
}

export interface JoinEvent {
  action: "join";
  room_id: string;
  room_code: string;
  /** `is_host` が true なら、ホストとして入った（ホストとして戻った · ホストのいないルームへ入った）。 */
  user: User;
  resume_token?: string;
  /** 今の再生状態（入った人はこれに合わせる。ホストには聞かない）と、サーバー時刻（ms）。 */
  state?: PlaybackState;
  server_time?: number;
  fixed_room?: FixedRoomRef;
}

/**
 * 常設ルームに別の作品が読み込まれた。今の集まりは閉じる（続けて `room_deleted` も届く）ので、
 * 新しい集まり（`service` の再生ページの `part_id` の話 · `room_id`）へ移る。
 */
export interface RoomMovedEvent {
  action: "room_moved";
  /** `StreamingService` の slug。知らない値（backend が先に増えた）もありうるので、`isStreamingService` で確かめてから使う。 */
  service: string;
  part_id: string;
  room_id: string;
  title: string;
  /** 読み込んだ人。 */
  user: User;
}

export interface ServerMessageEvent {
  action: "server_message";
  /**
   * `failed_spectate` はタイマー画面（frontend）にだけ届く。`failed_load` は常設ルームに
   * 読み込めなかった（常設ルームが無い · オーナーだけが読み込める）。`failed_create` は接続元が
   * 1 時間に作れるルームの数を超えた（続けて 1008 で閉じる）。`failed_join` はルームが無い · 満員。
   */
  message_type:
    | "failed_join"
    | "failed_spectate"
    | "failed_load"
    | "failed_create"
    | "host_change"
    | "room_deleted";
}

export interface UserAddEvent {
  action: "user_add";
  user: User;
}

export interface UserListEvent {
  action: "user_list";
  user_list: User[];
}

export interface LeaveEvent {
  action: "leave";
  user: User;
}

/** `sync_request` への答え。サーバーが持つ再生状態から、聞いた本人へ直接返る（状態の無いルームでは返らない）。 */
export interface SyncResponseEvent {
  action: "sync_response";
  state: PlaybackState;
}

export interface OperationNotificationEvent {
  action: "operation_notification";
  operation: string;
  user: User;
}

export interface ReactionEvent {
  action: "reaction";
  /** デフォルト名（`fav` 等）または エクストラ id（Noto コードポイント）。 */
  reaction_type: string;
  /** 「ユーザー名 : リアクション」の表示に使う。 */
  user: User;
}

export interface EffectEvent {
  action: "effect";
  /** `domain/effects.ts` の `EffectType`。知らない値（新しい版が送った種類）は捨てる。 */
  effect_type: string;
  /** 「ユーザー名 が 〜 を送りました」の表示に使う。 */
  user: User;
}

/** create / join のときと、ホストが変えたときに届く。 */
export interface RoomSettingEvent {
  action: "room_setting";
  one_way: boolean;
  owner_leave_delete: boolean;
  disable_reaction: boolean;
}

export type IncomingMessage =
  | VideoOperationEvent
  | OpResultEvent
  | PongEvent
  | CreateEvent
  | JoinEvent
  | RoomMovedEvent
  | ServerMessageEvent
  | UserAddEvent
  | UserListEvent
  | LeaveEvent
  | SyncResponseEvent
  | OperationNotificationEvent
  | ReactionEvent
  | EffectEvent
  | RoomSettingEvent;
