/** Boundaries of the sync logic. The presentation layer implements them. */

import type {
  FixedRoomRef,
  IncomingMessage,
  NavHint,
  OutgoingMessage,
  PlayerOption,
  User,
} from "@/domain/protocol";
import type { ConnectionStatus } from "@/domain/connectionStatus";
import type { HistoryEntryInput } from "@/domain/history";
import type { EffectType } from "@/domain/effects";
import type { ReactionType } from "@/domain/reactions";
import type { RoomSettings } from "@/domain/roomSettings";
import type { ReactionDisplayMode, Settings } from "@/domain/settings";

export interface PartySocketHandlers {
  onOpen?: () => void;
  onMessage: (message: IncomingMessage) => void;
  /** `code` は WebSocket の close code（サーバーが閉じた理由。分からなければ省く）。 */
  onClose: (code?: number) => void;
}

/** The party WebSocket. `connect()` again replaces the previous connection. */
export interface PartySocket {
  connect(handlers: PartySocketHandlers): void;
  /** Throws when the socket is closing or closed. */
  send(message: OutgoingMessage): void;
  close(): void;
  /** 応答の無い接続を見切る。閉じるが、その `onClose` は呼ばれない。 */
  abandon(): void;
}

export interface Notifier {
  success(message: string): void;
  info(message: string): void;
  alert(message: string): void;
}

/** プレイヤーの今の状態。読むだけで、プレイヤーには触らない。 */
export interface PlayerSnapshot {
  /** 再生している話（ページの URL から読む）。 */
  partId: string;
  time: number;
  /** 長さ（秒）。分からなければ NaN。 */
  duration: number;
  paused: boolean;
  rate: number;
  /** 今の位置の映像を持っているか（`readyState >= HAVE_CURRENT_DATA`）。 */
  ready: boolean;
  seeking: boolean;
  /** 最後まで再生し終えたか。 */
  ended: boolean;
}

/**
 * Controls the service's player (dアニメストア / DMM TV) and reads its state.
 *
 * 動かす側（`play` など）は「そうなるように頼む」だけで、すぐ・必ず反映されるとは限らない
 * （自動再生の制限 · 読み込み中 · 遅い端末）。結果は `read()` で確かめる（`SyncEngine`）。
 */
export interface PlayerController {
  /** プレイヤーがまだ無ければ null（DMM TV の話の切り替えの途中など）。 */
  read(): PlayerSnapshot | null;
  /** 送信用の形（`read()` に `src` を足したもの）。 */
  getOption(): PlayerOption;
  getTitle(): string;
  play(): void;
  pause(): void;
  seek(time: number): void;
  setRate(rate: number): void;
  /**
   * ページを読み込み直さずに `partId` の話へ移る。移り始められたら true（着いたかは `read()` の
   * `partId` で確かめる）。その手段が無ければ false。
   */
  navigate(partId: string): Promise<boolean>;
  /** 話を移す操作（「次の話」のボタンなど）を手元のプレイヤーへ当てる。扱えなければ false。 */
  applyHint(hint: NavHint): boolean;
  /**
   * ページを読み込み直して `partId` の話へ入り直す（最後の手段。接続は切れ、新しい参加者として
   * 戻る）。読み込み直しが続いているなどで見送ったら false。
   */
  reloadTo(partId: string): boolean;
}

/** Renders the sidebar (share/history/users/control panels). */
export interface SidebarView {
  setShareLink(roomUrl: string): void;
  setJoined(joined: boolean): void;
  setSelfUserId(userId: string): void;
  showSharePanel(): void;
  setConnectionStatus(status: ConnectionStatus): void;
  addHistory(entry: HistoryEntryInput): void;
  updateUserList(users: User[]): void;
  setRoomSettings(settings: RoomSettings): void;
  /** 固定ルームの集まりなら、その固定ルーム（共有パネルに名前を出す）。そうでなければ null。 */
  setFixedRoom(fixedRoom: FixedRoomRef | null): void;
  resetToCreate(): void;
}

export interface ReactionPlayOptions {
  userName?: string;
  mode?: ReactionDisplayMode;
}

/** Plays the on-screen reaction animations. */
export interface ReactionView {
  /** 既定の名前（`fav` など）か、エクストラの Noto コードポイント。 */
  play(id: string, opts?: ReactionPlayOptions): void;
}

/** Plays the full-screen effects (fireworks etc.) over the player. */
export interface EffectView {
  play(effect: EffectType, opts?: { userName?: string }): void;
}

export interface SettingsProvider {
  current(): Settings;
}

/** Fire-and-forget; persisted locally, never sent to the backend. */
export interface StatsRecorder {
  roomCreated(): void;
  roomJoined(): void;
  reactionSent(type: ReactionType): void;
  effectSent(type: EffectType): void;
  connectionEnded(durationMs: number): void;
}
