/** Boundaries of the sync logic. The presentation layer implements them. */

import type {
  IncomingMessage,
  OutgoingMessage,
  PlayerOption,
  SyncOption,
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

/** Controls the service's player (dアニメストア / DMM TV) and reads its state. */
export interface PlayerController {
  getOption(): PlayerOption;
  getTitle(): string;
  onAction(operation: string, option: SyncOption): void;
  /** true の間は基準の状態に合わせ直している途中なので、ホストでもハートビートを送らない。 */
  readonly isSettling?: boolean;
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
  connectionEnded(durationMs: number): void;
}
