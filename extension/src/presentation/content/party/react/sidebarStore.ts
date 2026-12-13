import type { SidebarView } from "@/application/ports";
import type { ConnectionStatus } from "@/domain/connectionStatus";
import type { HistoryEntryInput } from "@/domain/history";
import type { FixedRoomRef, User } from "@/domain/protocol";
import {
  type RoomSettings,
  DEFAULT_ROOM_SETTINGS,
} from "@/domain/roomSettings";

export type SidebarTab = "share" | "history" | "users" | "control";

/** `?party=create|join`; `normal` is plain playback without a party. */
export type PartyMode = "create" | "join" | "normal";

export interface HistoryEntry extends HistoryEntryInput {
  id: number;
  time: string;
}

export interface SidebarState {
  /** Hidden outside a party and in fullscreen. */
  visible: boolean;
  collapsed: boolean;
  mode: PartyMode;
  joined: boolean;
  connectionStatus: ConnectionStatus;
  /**
   * この版の拡張機能では、backend がルームを作らせない（求める版に届いていない）。
   * 版はページを開いている間は変わらないので、一度立てたら戻さない。
   */
  updateRequired: boolean;
  /**
   * 「ルームを作成」が押されたが、最初のヘルスチェック · バージョン確認の結果を待っている。
   * その間はボタンを無効にして「確認しています…」を出す。
   */
  createPending: boolean;
  activeTab: SidebarTab;
  shareUrl: string;
  shareTitle: string;
  users: User[];
  selfUserId: string;
  history: HistoryEntry[];
  roomSettings: RoomSettings;
  /** ルーム作成前に選んでいる設定。 */
  draftRoomSettings: RoomSettings;
  /** 常設ルームの集まりに入っていれば、その常設ルーム。 */
  fixedRoom: FixedRoomRef | null;
  /** 作成画面のうち、「常設ルームに読み込む」の画面を開いているか。 */
  pickingFixedRoom: boolean;
}

const INITIAL_STATE: SidebarState = {
  visible: false,
  collapsed: false,
  mode: "normal",
  joined: false,
  connectionStatus: "idle",
  updateRequired: false,
  createPending: false,
  activeTab: "share",
  shareUrl: "",
  shareTitle: "",
  users: [],
  selfUserId: "",
  history: [],
  roomSettings: DEFAULT_ROOM_SETTINGS,
  draftRoomSettings: DEFAULT_ROOM_SETTINGS,
  fixedRoom: null,
  pickingFixedRoom: false,
};

const EXPANDED_WIDTH_PX = 320;
const COLLAPSED_WIDTH_PX = 44;

/** Width the sidebar takes from the player, in px. */
export function sidebarWidth(
  state: Pick<SidebarState, "visible" | "collapsed" | "mode">,
): number {
  if (!state.visible || state.mode === "normal") return 0;
  return state.collapsed ? COLLAPSED_WIDTH_PX : EXPANDED_WIDTH_PX;
}

/** External store read with `useSyncExternalStore`. Snapshots are immutable. */
export class SidebarStore {
  private state: SidebarState = INITIAL_STATE;
  private seq = 0;
  private readonly listeners = new Set<() => void>();

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): SidebarState => this.state;

  private patch(next: Partial<SidebarState>): void {
    this.state = { ...this.state, ...next };
    this.listeners.forEach((listener) => listener());
  }

  setMode(mode: PartyMode): void {
    this.patch({ mode, visible: mode !== "normal" });
  }
  setJoined(joined: boolean): void {
    this.patch({ joined });
  }
  setConnectionStatus(status: ConnectionStatus): void {
    this.patch({ connectionStatus: status });
  }
  setUpdateRequired(updateRequired: boolean): void {
    this.patch({ updateRequired });
  }
  setCreatePending(createPending: boolean): void {
    this.patch({ createPending });
  }
  setActiveTab(activeTab: SidebarTab): void {
    this.patch({ activeTab });
  }
  setShareLink(shareUrl: string): void {
    this.patch({ shareUrl });
  }
  setShareTitle(shareTitle: string): void {
    this.patch({ shareTitle });
  }
  updateUsers(users: User[]): void {
    this.patch({ users });
  }
  setSelfUserId(selfUserId: string): void {
    this.patch({ selfUserId });
  }
  setRoomSettings(roomSettings: RoomSettings): void {
    this.patch({ roomSettings });
  }
  setDraftRoomSettings(draftRoomSettings: RoomSettings): void {
    this.patch({ draftRoomSettings });
  }
  setFixedRoom(fixedRoom: FixedRoomRef | null): void {
    this.patch({ fixedRoom });
  }
  setPickingFixedRoom(pickingFixedRoom: boolean): void {
    this.patch({ pickingFixedRoom });
  }
  show(): void {
    this.patch({ visible: true });
  }
  hide(): void {
    this.patch({ visible: false });
  }
  setCollapsed(collapsed: boolean): void {
    this.patch({ collapsed });
  }
  /**
   * Back to the create screen; the collapsed state, the episode title and the
   * version check's verdict survive.
   */
  resetToCreate(): void {
    this.patch({
      ...INITIAL_STATE,
      mode: "create",
      visible: true,
      collapsed: this.state.collapsed,
      shareTitle: this.state.shareTitle,
      updateRequired: this.state.updateRequired,
    });
  }

  addHistory(entry: HistoryEntryInput): void {
    this.patch({
      history: [
        ...this.state.history,
        { ...entry, id: ++this.seq, time: formatTime() },
      ],
    });
  }
}

export class SidebarController implements SidebarView {
  constructor(private readonly store: SidebarStore) {}

  setShareLink(roomUrl: string): void {
    this.store.setShareLink(roomUrl);
  }
  setJoined(joined: boolean): void {
    this.store.setJoined(joined);
  }
  setSelfUserId(userId: string): void {
    this.store.setSelfUserId(userId);
  }
  setConnectionStatus(status: ConnectionStatus): void {
    this.store.setConnectionStatus(status);
  }
  showSharePanel(): void {
    this.store.setActiveTab("share");
  }
  addHistory(entry: HistoryEntryInput): void {
    this.store.addHistory(entry);
  }
  updateUserList(users: User[]): void {
    this.store.updateUsers(users);
  }
  setRoomSettings(settings: RoomSettings): void {
    this.store.setRoomSettings(settings);
  }
  setFixedRoom(fixedRoom: FixedRoomRef | null): void {
    this.store.setFixedRoom(fixedRoom);
  }
  resetToCreate(): void {
    this.store.resetToCreate();
  }
}

function formatTime(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
}
