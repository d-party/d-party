import { type EffectType, isEffect } from "@/domain/effects";
import { describeOperation } from "@/domain/history";
import type {
  CreateEvent,
  IncomingMessage,
  JoinEvent,
  OutgoingMessage,
  User,
} from "@/domain/protocol";
import { isDefaultReaction } from "@/domain/reactions";
import {
  type RoomSettings,
  DEFAULT_ROOM_SETTINGS,
  diffRoomSettings,
  fromWire,
  isDefaultRoomSettings,
} from "@/domain/roomSettings";

import type { ActionGuard } from "./ActionGuard";
import type {
  EffectView,
  Notifier,
  PartySocket,
  PlayerController,
  ReactionView,
  SettingsProvider,
  SidebarView,
  StatsRecorder,
} from "./ports";

export interface RoomSessionDeps {
  client: PartySocket;
  /** 共有リンク（ロビー）の URL。`roomCode` は create / join の応答の `room_code`。 */
  shareLinkFor: (roomCode: string) => string;
  player: PlayerController;
  sidebar: SidebarView;
  reactions: ReactionView;
  effects: EffectView;
  notifier: Notifier;
  settings: SettingsProvider;
  guard: ActionGuard;
  stats: StatsRecorder;
}

const SERVER_DISCONNECTED = "サーバーとの通信が終了";
const CONNECT_FAILED = "サーバーへの接続に失敗しました";
const RECONNECTING = "サーバーとの接続が切れました。再接続しています";
/** 履歴の 1 行に収まる長さ。 */
const RECONNECTING_HISTORY = "接続が切れました（再接続中）";
const RECONNECTED = "再接続しました";
/**
 * サーバーがこの code で閉じたら入り直さない。1008 は送った内容を受け付けなかった（入り直しても
 * 繰り返す）、4001 は同じ参加者の別の接続に取って代わられた。
 */
const NO_RECONNECT_CLOSE_CODES: ReadonlySet<number> = new Set([1008, 4001]);

/** 入室が受理される前に送ってよい action（`RoomSession.send`）。 */
const SENDABLE_BEFORE_JOIN: ReadonlySet<OutgoingMessage["action"]> = new Set([
  "create",
  "join",
  "leave",
]);

/** 切断から同じルームへ戻ろうとしている間の状態。 */
interface Reconnect {
  /** 切れた時刻（戻れた直後にまた切れたら、その時刻）。打ち切りまでの時間をここから数える。 */
  startedAt: number;
  /** 試した回数。待つ間隔を決める。 */
  attempt: number;
  /** 戻れた回数。戻りかけのうちに切れるのが続いたら打ち切る。 */
  rejoins: number;
  /** 次の試行、試行の応答待ち、または「戻れた状態が続いた」と見なすまでのタイマー。 */
  timer: number | null;
}

/**
 * Orchestrates a watch-together session over the party WebSocket. Remote
 * operations are applied under the {@link ActionGuard} so the media events
 * they trigger are not echoed back to the server.
 */
export class RoomSession {
  private readonly deps: RoomSessionDeps;

  private _inRoom = false;
  private joined = false;
  private resetDelayMs = 100;
  // 自分からソケットを閉じたとき、onClose の切断アラートを出さない。
  private intentionalTeardown = false;
  private _isHost = false;
  // ホストが再生状態を定期配信してゲストのずれを直す。
  private heartbeatTimer: number | null = null;
  private static readonly HEARTBEAT_MS = 5000;
  // 手動の sync のときだけトーストを出す（join 直後の自動 sync では出さない）。
  private pendingManualSyncToast = false;
  // 自分が出した sync_request への応答だけを適用する。要求していない sync_response で
  // 他人に再生を動かされないように（サーバもホスト以外からの sync_response は捨てる）。
  private syncRequestedAt: number | null = null;
  private static readonly SYNC_RESPONSE_TIMEOUT_MS = 10000;
  // 接続時間のうち、まだ統計へ足していない区間の開始時刻。
  private connectedAt: number | null = null;
  // タブを閉じると切断ハンドラが走らないことがあるので、定期的に書き出す。
  private connectionCheckpointTimer: number | null = null;
  private static readonly CONNECTION_CHECKPOINT_MS = 60000;

  private roomSettings: RoomSettings = DEFAULT_ROOM_SETTINGS;
  // 入室直後の room_setting は初期値なので、変更として通知しない。
  private roomSettingsInitialized = false;
  // 作成時に選んだ設定。create の応答後に update_setting で送る。
  private pendingSettings: RoomSettings | null = null;
  private lastOneWayNoticeAt = 0;
  private static readonly ONE_WAY_NOTICE_THROTTLE_MS = 3000;
  // 受信した操作を適用すると seek → playing のように複数のメディアイベントが続き、
  // 後続は guard の再開後に届く。この時刻の直後のイベントは自分の操作として扱わない。
  private lastRemoteApplyAt = 0;
  private static readonly REMOTE_APPLY_ECHO_MS = 500;

  // 入室しているルームと、同じ参加者として戻るための値（対応していないサーバでは null）。
  private _roomId: string | null = null;
  private resumeToken: string | null = null;
  // 入室後に接続が切れたら（サーバーの入れ替え · 回線の瞬断）、同じルームへ入り直す。
  private reconnect: Reconnect | null = null;
  // サーバが離席者を待つのは 60 秒。過ぎても新しい参加者として入り直せるので、少し長く粘る。
  private static readonly RECONNECT_GIVE_UP_MS = 75000;
  private static readonly RECONNECT_BASE_DELAY_MS = 1000;
  private static readonly RECONNECT_MAX_DELAY_MS = 10000;
  // サーバーの入れ替えでは全員が同時に切れる。同時に押し寄せないよう、待ち時間を散らす。
  private static readonly RECONNECT_JITTER_MS = 1500;
  // 戻れてからこの時間は「まだ戻りかけ」と見なし、また切れたら待つ間隔を続きから数える。
  private static readonly RECONNECT_SETTLE_MS = 30000;
  // 戻りかけのうちに切れるのがこの回数続いたら（入り直すたびにサーバーに切られる）打ち切る。
  private static readonly RECONNECT_MAX_REJOINS = 5;
  // 1 回の試行（接続 → join の応答）を待つ上限。応答の無い接続で止まらないようにする。
  private static readonly RECONNECT_ATTEMPT_TIMEOUT_MS = 10000;

  constructor(deps: RoomSessionDeps) {
    this.deps = deps;
  }

  /** 入室中か。接続が切れて戻ろうとしている間も true（退室の操作で打ち切れるように）。 */
  get inRoom(): boolean {
    return this._inRoom || this.reconnect !== null;
  }

  /** 自分がホストか（create した人、またはホストの退室で委譲された人）。 */
  get isHost(): boolean {
    return this._isHost;
  }

  /** 入室しているルームの id。入室前と退室後は null。 */
  get roomId(): string | null {
    return this._roomId;
  }

  /** `settings` は create の応答後に `update_setting` で送る（既定値なら送らない）。 */
  createRoom(partId: string, title = "", settings?: RoomSettings): void {
    this.cancelReconnect();
    this._inRoom = true;
    this.joined = false;
    this.resetDelayMs = 100;
    this.roomSettingsInitialized = false;
    this.pendingSettings = settings ?? null;
    this.deps.sidebar.setConnectionStatus("idle");
    this.openSocket(() => {
      this.send({
        action: "create",
        user_name: this.userName,
        user_icon: this.userIcon,
        part_id: partId,
        title,
        request_id: now(),
      });
    });
  }

  /** ホスト以外が送ってもサーバが無視する。 */
  updateSetting(settings: RoomSettings): void {
    this.roomSettings = settings;
    this.send({
      action: "update_setting",
      one_way: settings.oneWay,
      owner_leave_delete: settings.ownerLeaveDelete,
      disable_reaction: settings.disableReaction,
      request_id: now(),
    });
  }

  /** Join an existing room and immediately request a sync to the host. */
  joinRoom(roomId: string): void {
    this.cancelReconnect();
    this.resetDelayMs = 200;
    this.deps.sidebar.setConnectionStatus("idle");
    this.sendJoin(roomId);
  }

  private sendJoin(roomId: string, resumeToken?: string): void {
    this._inRoom = true;
    this.joined = false;
    this.roomSettingsInitialized = false;
    this.openSocket(() => {
      this.send({
        action: "join",
        user_name: this.userName,
        user_icon: this.userIcon,
        room_id: roomId,
        ...(resumeToken ? { resume_token: resumeToken } : {}),
        request_id: now(),
      });
      this.deps.guard.allow();
    });
  }

  // OPEN 前に send() すると InvalidStateError になるので、最初の送信は onOpen で行う。
  private openSocket(onOpen: () => void): void {
    // 前の接続の close は client が捨てるので、フラグを持ち越さない。
    this.intentionalTeardown = false;
    this.deps.client.connect({
      onOpen,
      onMessage: (message) => this.handleMessage(message),
      onClose: (code) => {
        if (this.intentionalTeardown) {
          this.intentionalTeardown = false;
          return;
        }
        if (
          !NO_RECONNECT_CLOSE_CODES.has(code ?? 0) &&
          (this.joined || this.reconnect) &&
          this._roomId !== null
        ) {
          this.handleDrop(this._roomId);
          return;
        }
        if (this.joined) {
          this.deps.notifier.alert(SERVER_DISCONNECTED);
        } else if (this._inRoom) {
          this.deps.notifier.alert(CONNECT_FAILED);
          this.deps.sidebar.addHistory({
            direction: "system",
            icon: "error",
            label: CONNECT_FAILED,
          });
        }
        this.resetRoomState();
        this.joined = false;
        this.deps.sidebar.setJoined(false);
        this.deps.sidebar.setConnectionStatus("failed");
      },
    });
  }

  /** 入室後に接続が切れた。画面は入室中のまま、同じルームへ入り直す。 */
  private handleDrop(roomId: string): void {
    const { sidebar, notifier } = this.deps;
    if (this.joined) {
      if (
        this.reconnect &&
        this.reconnect.rejoins >= RoomSession.RECONNECT_MAX_REJOINS
      ) {
        this.giveUpReconnect();
        return;
      }
      // 切れた直後。戻れるまで何も送らない（ハートビートも止める）。
      this.joined = false;
      this.stopHeartbeat();
      this.endConnectionTracking();
      this.closeSyncWindow();
      // 戻れた直後にまた切れたとき。待つ間隔は続きから、打ち切りまでの時間は数え直す
      // （サーバーの猶予は切れるたびに始まり直す）。
      if (this.reconnect) this.reconnect.startedAt = now();
      sidebar.setConnectionStatus("reconnecting");
      notifier.info(RECONNECTING);
      sidebar.addHistory({
        direction: "system",
        icon: "info",
        label: RECONNECTING_HISTORY,
      });
    }
    this._inRoom = false;
    if (this.reconnect?.timer != null)
      window.clearTimeout(this.reconnect.timer);
    this.reconnect ??= {
      startedAt: now(),
      attempt: 0,
      rejoins: 0,
      timer: null,
    };
    const reconnect = this.reconnect;
    if (now() - reconnect.startedAt > RoomSession.RECONNECT_GIVE_UP_MS) {
      this.giveUpReconnect();
      return;
    }
    const backoff = Math.min(
      RoomSession.RECONNECT_BASE_DELAY_MS * 2 ** reconnect.attempt,
      RoomSession.RECONNECT_MAX_DELAY_MS,
    );
    const delay = backoff + Math.random() * RoomSession.RECONNECT_JITTER_MS;
    reconnect.attempt += 1;
    reconnect.timer = window.setTimeout(() => {
      this.sendJoin(roomId, this.resumeToken ?? undefined);
      // 応答が無ければ見切って、次の試行（か打ち切り）へ。
      reconnect.timer = window.setTimeout(() => {
        reconnect.timer = null;
        this.deps.client.abandon();
        this.handleDrop(roomId);
      }, RoomSession.RECONNECT_ATTEMPT_TIMEOUT_MS);
    }, delay);
  }

  private giveUpReconnect(): void {
    const { sidebar, notifier } = this.deps;
    notifier.alert(SERVER_DISCONNECTED);
    sidebar.addHistory({
      direction: "system",
      icon: "error",
      label: SERVER_DISCONNECTED,
    });
    this.resetRoomState();
    this.joined = false;
    sidebar.setJoined(false);
    sidebar.setConnectionStatus("failed");
  }

  private cancelReconnect(): void {
    if (this.reconnect?.timer != null)
      window.clearTimeout(this.reconnect.timer);
    this.reconnect = null;
  }

  /** 切断から戻れた。ホストはハートビートを再開し、ゲストはホストの再生状態に合わせ直す。 */
  private handleRejoined(reconnect: Reconnect): void {
    const { sidebar, notifier } = this.deps;
    notifier.success(RECONNECTED);
    sidebar.addHistory({
      direction: "system",
      icon: "info",
      label: RECONNECTED,
    });
    // すぐにまた切れたら、試行を数え直さずに続きから（RECONNECT_SETTLE_MS）。
    if (reconnect.timer != null) window.clearTimeout(reconnect.timer);
    reconnect.rejoins += 1;
    reconnect.timer = window.setTimeout(() => {
      if (this.reconnect === reconnect) this.reconnect = null;
    }, RoomSession.RECONNECT_SETTLE_MS);
  }

  private resetRoomState(): void {
    this.stopHeartbeat();
    this.endConnectionTracking();
    this.cancelReconnect();
    this._roomId = null;
    this.resumeToken = null;
    this._isHost = false;
    this._inRoom = false;
    this.roomSettings = DEFAULT_ROOM_SETTINGS;
    this.pendingSettings = null;
    this.closeSyncWindow();
  }

  private closeSyncWindow(): void {
    this.syncRequestedAt = null;
    this.pendingManualSyncToast = false;
  }

  private startConnectionTracking(): void {
    this.connectedAt = now();
    if (this.connectionCheckpointTimer !== null) return;
    this.connectionCheckpointTimer = window.setInterval(() => {
      this.checkpointConnection();
    }, RoomSession.CONNECTION_CHECKPOINT_MS);
  }

  private checkpointConnection(): void {
    if (this.connectedAt === null) return;
    const at = now();
    this.deps.stats.connectionEnded(at - this.connectedAt);
    this.connectedAt = at;
  }

  // connectedAt を null にするので、leave() → onClose で二重に数えない。
  private endConnectionTracking(): void {
    this.checkpointConnection();
    this.connectedAt = null;
    if (this.connectionCheckpointTimer !== null) {
      window.clearInterval(this.connectionCheckpointTimer);
      this.connectionCheckpointTimer = null;
    }
  }

  private get operationBlocked(): boolean {
    return this.roomSettings.oneWay && !this._isHost;
  }

  // seek / ratechange は連続して発火するので間引く。
  private noticeOneWayBlocked(): void {
    const t = now();
    if (t - this.lastOneWayNoticeAt < RoomSession.ONE_WAY_NOTICE_THROTTLE_MS)
      return;
    this.lastOneWayNoticeAt = t;
    this.deps.notifier.alert("一方通行モードでは操作できません");
  }

  sendVideoOperation(operation: string): void {
    // 送らないだけだと手元のプレイヤーがルームからずれるので、ホストへ sync して戻す。
    if (this.operationBlocked) {
      if (now() - this.lastRemoteApplyAt < RoomSession.REMOTE_APPLY_ECHO_MS) {
        return;
      }
      this.noticeOneWayBlocked();
      this.requestSync({ manual: false });
      return;
    }
    this.sendPlayerState(operation);
    this.deps.guard.allow();
  }

  private sendPlayerState(operation: string): void {
    this.send({
      action: "video_operation",
      operation,
      option: this.deps.player.getOption(),
      title: this.deps.player.getTitle(),
      request_id: now(),
    });
  }

  requestSync(opts: { manual?: boolean } = {}): void {
    // ホストの sync_request は自分には返らない（サーバはホストへだけ送り、送り主は除く）。
    // 受け付けの窓を開けると、偽の sync_response でホストの再生を動かされうる。
    if (this._isHost) return;
    // 前の手動 sync に応答が来ないまま期限が過ぎていたら、そのトーストの予約は捨てる
    // （自動の sync で「シンクしました」と出さない）。
    if (
      this.syncRequestedAt === null ||
      now() - this.syncRequestedAt > RoomSession.SYNC_RESPONSE_TIMEOUT_MS
    ) {
      this.pendingManualSyncToast = false;
    }
    if (opts.manual ?? true) this.pendingManualSyncToast = true;
    this.syncRequestedAt = now();
    this.send({ action: "sync_request", request_id: now() });
    this.deps.guard.allow();
  }

  private sendSyncResponse(toUser: User): void {
    this.send({
      action: "sync_response",
      to_user: toUser,
      option: this.deps.player.getOption(),
      request_id: now(),
    });
    this.deps.guard.allow();
  }

  sendActionNotification(operation: string): void {
    if (this.operationBlocked) {
      this.noticeOneWayBlocked();
      return;
    }
    this.send({
      action: "operation_notification",
      operation,
      request_id: now(),
    });
  }

  requestUserList(): void {
    this.send({ action: "user_list", request_id: now() });
  }

  /** 自分にも `room_deleted` が届き、そこで UI を戻す。 */
  deleteRoom(): void {
    this.send({ action: "delete_room", request_id: now() });
  }

  sendReaction(reactionId: string): void {
    // 自分の画面には呼び出し側が表示済み。
    if (this.roomSettings.disableReaction) {
      return;
    }
    this.send({
      action: "reaction",
      reaction_type: reactionId,
      request_id: now(),
    });
    if (isDefaultReaction(reactionId)) {
      this.deps.stats.reactionSent(reactionId);
    }
  }

  /** リアクションの一種として扱う。リアクション禁止のルームでは送らない（自分の画面にだけ出る）。 */
  sendEffect(effect: EffectType): void {
    // 自分の画面には呼び出し側が表示済み。
    if (this.roomSettings.disableReaction) {
      return;
    }
    this.send({ action: "effect", effect_type: effect, request_id: now() });
  }

  /** 退室する。サイドバーを隠す・作成画面へ戻すのは呼び出し側。 */
  leave(): void {
    this.send({ action: "leave", request_id: now() });
    // サーバは leave を受けて接続を閉じる。自分で退室したので切断のアラートは出さない。
    this.intentionalTeardown = true;
    this.joined = false;
    this.resetRoomState();
    this.deps.sidebar.setJoined(false);
    this.deps.sidebar.setConnectionStatus("idle");
  }

  private startHeartbeat(): void {
    if (this.heartbeatTimer !== null) return;
    this.heartbeatTimer = window.setInterval(() => {
      if (
        this._isHost &&
        this._inRoom &&
        this.joined &&
        !this.deps.player.isSettling
      ) {
        this.sendPlayerState("sync");
      }
    }, RoomSession.HEARTBEAT_MS);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      window.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private send(message: OutgoingMessage): void {
    // 入室が受理される前（最初の接続と再接続の試行中）に送れるのは create / join / leave だけ。
    // 接続中（CONNECTING）の送信は client が溜めて join より先に流すので、ここで止めないと
    // 再接続の間の操作が未入室の接続からサーバーへ届く（サーバーは捨てる）。
    if (!this.joined && !SENDABLE_BEFORE_JOIN.has(message.action)) return;
    try {
      if (this._inRoom) this.deps.client.send(message);
    } catch {
      this.deps.notifier.alert(SERVER_DISCONNECTED);
      this.deps.sidebar.addHistory({
        direction: "system",
        icon: "error",
        label: SERVER_DISCONNECTED,
      });
      this._inRoom = false;
    }
  }

  private handleMessage(message: IncomingMessage): void {
    // 退室してからサーバが接続を閉じるまでに届いた配信は当てない。
    if (!this._inRoom) return;
    this.dispatch(message);
    window.setTimeout(() => {
      this.deps.guard.allow();
    }, this.resetDelayMs);
  }

  private dispatch(message: IncomingMessage): void {
    const { player, sidebar, reactions, effects, notifier, settings } =
      this.deps;
    switch (message.action) {
      case "video_operation":
        this.deps.guard.suppress();
        this.lastRemoteApplyAt = now();
        player.onAction(message.operation, message.option);
        break;
      case "create":
        this.enterRoom(message);
        this._isHost = true;
        this.deps.stats.roomCreated();
        this.startHeartbeat();
        sidebar.showSharePanel();
        notifier.success("ルームの作成に成功しました");
        sidebar.addHistory({
          direction: "system",
          icon: "party",
          label: "ルームを作成しました",
        });
        if (
          this.pendingSettings &&
          !isDefaultRoomSettings(this.pendingSettings)
        ) {
          this.updateSetting(this.pendingSettings);
        }
        this.pendingSettings = null;
        break;
      case "join": {
        const reconnect = this.reconnect;
        this.enterRoom(message);
        // ホストとして戻った（切断の前からホスト）か、ホストのいないルームへ入った。
        this._isHost = message.user.is_host === true;
        if (reconnect) {
          this.handleRejoined(reconnect);
        } else {
          this.deps.stats.roomJoined();
          notifier.success("ルームに参加");
        }
        if (this._isHost) {
          this.startHeartbeat();
        } else {
          // join の応答より前に送ると、サーバでユーザーが未作成のまま処理されて落ちる。
          this.requestSync({ manual: false });
        }
        break;
      }
      case "server_message":
        if (message.message_type === "host_change") {
          // ホストのいないルームへ入ったときは、join の応答でもうホストになっている。
          if (this._isHost) break;
          this._isHost = true;
          this.startHeartbeat();
          notifier.info("ルームのホスト権限を獲得");
          sidebar.addHistory({
            direction: "system",
            icon: "host",
            label: "ホスト権限を獲得しました",
          });
        } else if (message.message_type === "room_deleted") {
          this.handleRoomDeleted();
        } else if (message.message_type === "failed_join") {
          // 戻ろうとしたルームがもう無い。サーバが続けて接続を閉じるが、入り直さない。
          this.cancelReconnect();
          this.joined = false;
          notifier.alert("ルームに参加できませんでした");
          sidebar.addHistory({
            direction: "system",
            icon: "error",
            label: "ルームに参加できませんでした",
          });
          sidebar.setConnectionStatus("failed");
        }
        break;
      case "user_add":
        notifier.info(`『${message.user.user_name}』さんが参加 🎉`);
        sidebar.addHistory({
          direction: "system",
          icon: "join",
          label: `『${message.user.user_name}』さんが入室`,
          user: message.user.user_name,
          userIcon: message.user.user_icon,
        });
        break;
      case "user_list":
        sidebar.updateUserList(message.user_list);
        break;
      case "leave":
        notifier.info(`『${message.user.user_name}』さんが退室`);
        sidebar.addHistory({
          direction: "system",
          icon: "leave",
          label: `『${message.user.user_name}』さんが退室`,
          user: message.user.user_name,
          userIcon: message.user.user_icon,
        });
        break;
      case "sync_request":
        this.sendSyncResponse(message.user);
        break;
      case "sync_response": {
        if (this.syncRequestedAt === null) break;
        const expired =
          now() - this.syncRequestedAt > RoomSession.SYNC_RESPONSE_TIMEOUT_MS;
        const manual = this.pendingManualSyncToast;
        this.closeSyncWindow();
        if (expired) break;
        this.deps.guard.suppress();
        this.lastRemoteApplyAt = now();
        player.onAction("sync", message.option);
        if (manual) {
          this.deps.notifier.info("再生状況をホストにシンク");
          this.deps.sidebar.addHistory({
            direction: "system",
            icon: "sync",
            label: "再生状況をホストにシンクしました",
          });
        }
        break;
      }
      case "operation_notification":
        this.notifyOperation(
          message.operation,
          message.user.user_name,
          message.user.user_icon,
        );
        break;
      case "reaction":
        if (!settings.current().hideReaction) {
          reactions.play(message.reaction_type, {
            userName: message.user.user_name,
            mode: settings.current().reactionDisplay,
          });
        }
        break;
      case "effect":
        if (
          !settings.current().hideEffect &&
          isEffect(message.effect_type)
        ) {
          effects.play(message.effect_type, {
            userName: message.user.user_name,
          });
        }
        break;
      case "room_setting": {
        const previousSettings = this.roomSettings;
        this.roomSettings = fromWire(message);
        sidebar.setRoomSettings(this.roomSettings);
        // 変えた本人（ホスト）には通知しない。
        if (this.roomSettingsInitialized && !this._isHost) {
          this.notifyRoomSettingChanges(previousSettings, this.roomSettings);
        }
        this.roomSettingsInitialized = true;
        break;
      }
    }
  }

  /** create / join をサーバが受理した。 */
  private enterRoom({
    room_id,
    room_code,
    user,
    resume_token,
  }: CreateEvent | JoinEvent): void {
    const { sidebar } = this.deps;
    this._roomId = room_id;
    this.resumeToken = resume_token ?? null;
    this.joined = true;
    this.startConnectionTracking();
    sidebar.setSelfUserId(user.user_id);
    sidebar.setShareLink(this.deps.shareLinkFor(room_code));
    sidebar.setJoined(true);
    sidebar.setConnectionStatus("connected");
  }

  private handleRoomDeleted(): void {
    this.intentionalTeardown = true;
    this.joined = false;
    this.resetRoomState();
    this.deps.client.close();
    this.deps.notifier.alert("ルームが削除されました");
    this.deps.sidebar.resetToCreate();
  }

  private notifyOperation(
    operation: string,
    userName: string,
    userIcon?: string,
  ): void {
    const meta = describeOperation(operation);
    if (!meta) return;
    this.deps.notifier.info(`『${userName}』さんが${meta.label}`);
    this.deps.sidebar.addHistory({
      direction: "received",
      icon: meta.icon,
      label: meta.label,
      user: userName,
      userIcon,
    });
  }

  private notifyRoomSettingChanges(
    previous: RoomSettings,
    next: RoomSettings,
  ): void {
    for (const change of diffRoomSettings(previous, next)) {
      const label = `『${change.label}』を${
        change.enabled ? "有効化" : "無効化"
      }しました`;
      this.deps.notifier.info(label);
      this.deps.sidebar.addHistory({
        direction: "system",
        icon: "info",
        label,
      });
    }
  }

  notifySentOperation(operation: string): void {
    if (this.operationBlocked) return;
    // 再接続中の操作は送っていない（戻ったらホストの再生状態に合わせ直す）。
    if (this.reconnect && !this.joined) return;
    const meta = describeOperation(operation);
    if (!meta) return;
    this.deps.notifier.success(meta.label);
    this.deps.sidebar.addHistory({
      direction: "sent",
      icon: meta.icon,
      label: meta.label,
    });
  }

  private get userName(): string {
    return this.deps.settings.current().userName;
  }

  private get userIcon(): string {
    return this.deps.settings.current().userIcon;
  }
}

const now = Date.now;
