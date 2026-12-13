import { type EffectType, isEffect } from "@/domain/effects";
import type { RoomMove } from "@/domain/fixedRooms";
import { describeOperation } from "@/domain/history";
import {
  type CreateEvent,
  type IncomingMessage,
  type JoinEvent,
  type NavHint,
  type OutgoingMessage,
  type RoomMovedEvent,
  isNavHint,
} from "@/domain/protocol";
import { isDefaultReaction } from "@/domain/reactions";
import {
  type RoomSettings,
  DEFAULT_ROOM_SETTINGS,
  diffRoomSettings,
  fromWire,
  isDefaultRoomSettings,
} from "@/domain/roomSettings";
import { isStreamingService } from "@/domain/settings";

import { ServerClock } from "./ServerClock";
import {
  type OperationKind,
  type OutgoingOperation,
  type PlayerEvent,
  SyncEngine,
} from "./SyncEngine";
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
  stats: StatsRecorder;
  /** 単調に進む時計（ms）。既定は `performance.now()`。 */
  mono?: () => number;
  /** 利用者が操作した直後か。既定は `navigator.userActivation.isActive`。 */
  userActive?: () => boolean;
  /** 操作ごとの id。既定は乱数。 */
  newOpId?: () => string;
  /**
   * 常設ルームの集まりが移った（別の作品が読み込まれた）ので、新しい集まりの再生ページへ移る。
   * 省くと移らずに作成画面へ戻る。
   */
  moveTo?: (move: RoomMove) => void;
}

/** 常設ルームに読み込むときの宛先（`createRoom`）。 */
export interface FixedRoomTarget {
  code: string;
  /** オーナーの鍵（持っていれば）。オーナーだけが読み込める常設ルームで要る。 */
  ownerKey?: string;
}

const SERVER_DISCONNECTED = "サーバーとの通信が終了";
const CONNECT_FAILED = "サーバーへの接続に失敗しました";
const RECONNECTING = "サーバーとの接続が切れました。再接続しています";
/** 履歴の 1 行に収まる長さ。 */
const RECONNECTING_HISTORY = "接続が切れました（再接続中）";
const RECONNECTED = "再接続しました";
const FOLLOW_FAILED =
  "参加者が別の話へ移りましたが、この画面では自動で移れませんでした。同じ話を開くと同期が続きます";
const LOAD_FAILED =
  "常設ルームに読み込めませんでした（常設ルームが削除された · オーナーだけが読み込める設定です）";
const CREATE_LIMITED =
  "ルームを作った回数が多すぎます。しばらく時間をおいてから作成してください";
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
 * Orchestrates a watch-together session over the party WebSocket.
 *
 * 再生の同期は {@link SyncEngine} が担う。ここは接続（入室 · 再接続）· サーバー時刻の見積もり
 * （{@link ServerClock}）· 通知と履歴を受け持ち、エンジンへメディアイベントと一定間隔の
 * `tick()` を渡す。
 */
export class RoomSession {
  private readonly deps: RoomSessionDeps;
  private readonly mono: () => number;
  private readonly clock: ServerClock;
  private readonly engine: SyncEngine;

  private _inRoom = false;
  private joined = false;
  // 自分からソケットを閉じたとき、onClose の切断アラートを出さない。
  private intentionalTeardown = false;
  private _isHost = false;
  // ホストは自分の再生状態を定期的に報告する。サーバーはタイムラインの今の位置を全員へ配り、
  // 配信を取りこぼした人 · タイマー画面がそれに合わせ直す。
  private heartbeatTimer: number | null = null;
  private static readonly HEARTBEAT_MS = 5000;
  // エンジンを進める間隔。プレイヤーとタイムラインを比べ、ずれていれば直す。
  private tickTimer: number | null = null;
  private static readonly TICK_MS = 250;
  // 端末の時計と単調な時計の進みがこれ以上食い違ったら（スリープ明けなど）、時計を見積もり直す。
  private static readonly CLOCK_JUMP_MS = 2000;
  private lastTickMono = 0;
  private lastTickWall = 0;
  // サーバー時刻の見積もり。入室直後に続けて数回、その後はときどき聞く（backend の
  // `throttle.py` の `ping` より十分に少なく）。
  private pingTimer: number | null = null;
  private pingsSent = 0;
  private static readonly PING_BURST = 3;
  private static readonly PING_BURST_INTERVAL_MS = 1000;
  private static readonly PING_INTERVAL_MS = 30000;
  // 全員が同じ間隔で聞かないよう散らす。
  private static readonly PING_JITTER_MS = 5000;
  // シークバーを動かすと続けて受け付けられるので、「スキップ」の通知は間引く。
  private lastSkipNoticeAt = 0;
  private static readonly SKIP_NOTICE_THROTTLE_MS = 1500;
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
  // 常設ルームの集まりが移ったとき、知らせを読む間だけ待ってから移る。
  private static readonly MOVE_DELAY_MS = 3000;
  /** 常設ルームの新しい集まりへ移るのを待っているタイマー（知らせを読む間）。 */
  private moveTimer: number | null = null;
  private lastOneWayNoticeAt = 0;
  private static readonly ONE_WAY_NOTICE_THROTTLE_MS = 3000;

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
    this.mono = deps.mono ?? (() => performance.now());
    this.clock = new ServerClock(this.mono);
    this.engine = new SyncEngine({
      player: deps.player,
      clock: this.clock,
      mono: this.mono,
      send: (operation) => this.sendOperation(operation),
      requestState: () => this.requestSync(),
      newOpId: deps.newOpId ?? randomOpId,
      // 対応していない環境では、操作かどうかを見分けられない。操作として扱う。
      userActive:
        deps.userActive ?? (() => navigator.userActivation?.isActive ?? true),
      blocked: () => this.operationBlocked,
      isHost: () => this._isHost,
      events: {
        onApplied: (kind, rate) => this.announce(kind, rate),
        onBlocked: () => this.noticeOneWayBlocked(),
        onFollowFailed: () => deps.notifier.alert(FOLLOW_FAILED),
      },
    });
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

  /**
   * `settings` は create の応答後に `update_setting` で送る（既定値なら送らない）。`fixedRoom` を渡すと
   * 常設ルームに読み込む（常設ルームの新しい集まりになり、続いていた集まりの人はここへ移る）。
   */
  createRoom(
    partId: string,
    title = "",
    settings?: RoomSettings,
    fixedRoom?: FixedRoomTarget,
  ): void {
    this.cancelReconnect();
    this.cancelMove();
    this._inRoom = true;
    this.joined = false;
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
        // ルームのタイムラインは、作った人のプレイヤーの今の状態から始まる。
        option: this.deps.player.getOption(),
        ...(fixedRoom
          ? {
              fixed_code: fixedRoom.code,
              ...(fixedRoom.ownerKey ? { owner_key: fixedRoom.ownerKey } : {}),
            }
          : {}),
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

  /** Join an existing room. 応答に載っている再生状態へ合わせる（ホストには聞かない）。 */
  joinRoom(roomId: string): void {
    this.cancelReconnect();
    this.cancelMove();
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
      // 切れた直後。戻れるまで何も送らない（ハートビートも止める）。切れている間の手元の操作は
      // ルームへ流さず、戻ったら応答の再生状態へ合わせ直す。
      this.joined = false;
      this.stopHeartbeat();
      this.stopSync();
      this.endConnectionTracking();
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

  /** 切断から戻れた。応答に載っていた再生状態へ合わせ直す（`dispatch` の `join`）。 */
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
    this.stopSync();
    this.endConnectionTracking();
    this.cancelReconnect();
    this._roomId = null;
    this.resumeToken = null;
    this._isHost = false;
    this._inRoom = false;
    this.roomSettings = DEFAULT_ROOM_SETTINGS;
    this.pendingSettings = null;
  }

  /** 入室が受理された。応答の再生状態からエンジンを始め、サーバー時刻を聞き始める。 */
  private startSync(message: CreateEvent | JoinEvent, settle: boolean): void {
    this.clock.reset();
    if (message.server_time !== undefined) this.clock.seed(message.server_time);
    this.engine.start(message.state ?? null, { settle });
    this.lastTickMono = this.mono();
    this.lastTickWall = now();
    this.tickTimer ??= window.setInterval(() => {
      this.tick();
    }, RoomSession.TICK_MS);
    this.pingsSent = 0;
    this.schedulePing(0);
  }

  private stopSync(): void {
    this.engine.stop();
    if (this.tickTimer !== null) {
      window.clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    if (this.pingTimer !== null) {
      window.clearTimeout(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private tick(): void {
    const mono = this.mono();
    const wall = now();
    const skew = wall - this.lastTickWall - (mono - this.lastTickMono);
    this.lastTickMono = mono;
    this.lastTickWall = wall;
    if (Math.abs(skew) > RoomSession.CLOCK_JUMP_MS) {
      // 端末がスリープしていた（単調な時計が止まっていた）か、時計が合わせ直された。
      // これまでの見積もりは使えないので、聞き直す。
      this.clock.reset();
      this.pingsSent = 0;
      this.schedulePing(0);
    }
    this.engine.tick();
  }

  private schedulePing(delayMs: number): void {
    if (this.pingTimer !== null) window.clearTimeout(this.pingTimer);
    this.pingTimer = window.setTimeout(() => {
      this.pingTimer = null;
      if (!this.joined) return;
      this.send({
        action: "ping",
        client_time: this.mono(),
        request_id: now(),
      });
      this.pingsSent += 1;
      this.schedulePing(
        this.pingsSent < RoomSession.PING_BURST
          ? RoomSession.PING_BURST_INTERVAL_MS
          : RoomSession.PING_INTERVAL_MS +
              Math.random() * RoomSession.PING_JITTER_MS,
      );
    }, delayMs);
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

  /** プレイヤー（video 要素）のイベントを渡す。入室していなければ何もしない。 */
  playerEvent(event: PlayerEvent): void {
    this.engine.playerEvent(event);
  }

  /** 利用者が、話を移す操作をした（dアニメストアの「次の話」のボタンなど）。 */
  localHint(hint: NavHint): void {
    this.engine.localHint(hint);
  }

  /** エンジンが決めた操作を送る。プレイヤーの状態は、送る瞬間のものを載せる。 */
  private sendOperation(operation: OutgoingOperation): boolean {
    if (!this.joined || !this._inRoom) return false;
    return this.send({
      action: "video_operation",
      operation: operation.kind,
      option: this.deps.player.getOption(),
      title: this.deps.player.getTitle(),
      ...(operation.opId === undefined ? {} : { op_id: operation.opId }),
      base_rev: operation.baseRev,
      ...(operation.at === undefined ? {} : { at: Math.round(operation.at) }),
      ...(operation.fromPartId === undefined
        ? {}
        : { from_part_id: operation.fromPartId }),
      request_id: now(),
    });
  }

  /**
   * 今の再生状態をサーバーに聞いて、合わせ直す。エンジンが取りこぼしに気付いたとき（`pong` の
   * `rev` · 操作の結果が届かない）と、DMM TV でミュートを戻したときに呼ぶ。利用者が押すボタンは無い
   * （ずれは `SyncEngine` が自動で直す）。
   */
  requestSync(): void {
    if (!this.joined) return;
    this.send({ action: "sync_request", request_id: now() });
  }

  /**
   * 自分の操作をサーバーが受け付けた。ほかの参加者へ通知し、設定に応じて自分にも出す。
   * 受け付けられた操作だけを通知するので、同じ状態への操作（反響）では通知が増えない。
   */
  private announce(kind: OperationKind, rate: number): void {
    const operation = notificationOf(kind, rate);
    if (operation === null) return;
    if (operation === "skip") {
      const at = now();
      if (at - this.lastSkipNoticeAt < RoomSession.SKIP_NOTICE_THROTTLE_MS) {
        return;
      }
      this.lastSkipNoticeAt = at;
    }
    this.sendActionNotification(operation);
    if (!this.deps.settings.current().selfNotification) {
      this.notifySentOperation(operation);
    }
  }

  private sendActionNotification(operation: string): void {
    if (this.operationBlocked) return;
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

  /**
   * 自分のリアクションを自分の画面に出し、ルームへ送る。リアクション禁止のルームでは送らず、
   * 自分の画面にだけ出す。入室していなければ何もしない。
   */
  sendReaction(reactionId: string): void {
    if (!this.inRoom) return;
    const { userName, reactionDisplay } = this.deps.settings.current();
    this.deps.reactions.play(reactionId, { userName, mode: reactionDisplay });
    if (this.roomSettings.disableReaction) {
      return;
    }
    const sent = this.send({
      action: "reaction",
      reaction_type: reactionId,
      request_id: now(),
    });
    // 実績に数えるのは、送れた標準のリアクションだけ（エフェクトと同じく、入室前 · 再接続中 ·
    // 送信の失敗では数えない）。
    if (sent && isDefaultReaction(reactionId)) {
      this.deps.stats.reactionSent(reactionId);
    }
  }

  /**
   * 自分のエフェクトを自分の画面に出し、ルームへ送る。リアクションの一種として扱い、リアクション
   * 禁止のルームでは送らない（自分の画面にだけ出る）。入室していなければ何もせず `false`（ボタンは
   * 待ち時間に入らない）。
   */
  sendEffect(effect: EffectType): boolean {
    if (!this.inRoom) return false;
    this.deps.effects.play(effect, {
      userName: this.deps.settings.current().userName,
    });
    if (this.roomSettings.disableReaction) {
      return true;
    }
    if (
      this.send({ action: "effect", effect_type: effect, request_id: now() })
    ) {
      this.deps.stats.effectSent(effect);
    }
    return true;
  }

  /** 退室する。サイドバーを隠す・作成画面へ戻すのは呼び出し側。 */
  leave(): void {
    this.cancelMove();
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
      // 合わせ直している途中 · 自分の操作の結果待ちの間は、エンジンが送らない。
      if (this._isHost && this._inRoom && this.joined) this.engine.heartbeat();
    }, RoomSession.HEARTBEAT_MS);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      window.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  /** 送れたら true。 */
  private send(message: OutgoingMessage): boolean {
    // 入室が受理される前（最初の接続と再接続の試行中）に送れるのは create / join / leave だけ。
    // 接続中（CONNECTING）の送信は client が溜めて join より先に流すので、ここで止めないと
    // 再接続の間の操作が未入室の接続からサーバーへ届く（サーバーは捨てる）。
    if (!this.joined && !SENDABLE_BEFORE_JOIN.has(message.action)) return false;
    if (!this._inRoom) return false;
    try {
      this.deps.client.send(message);
      return true;
    } catch {
      // 接続が閉じかけている（サーバーの入れ替えで 1012 が届いた直後など）。続けて届く onClose が
      // 再接続するか、戻れないことを知らせる。ここで「通信が終了」と出すと、すぐ後の「再接続して
      // います」と食い違う（ping · 定期報告 · 合わせ直しの操作は、その隙間にも送られる）。
      return false;
    }
  }

  private handleMessage(message: IncomingMessage): void {
    // 退室してからサーバが接続を閉じるまでに届いた配信は当てない。
    if (!this._inRoom) return;
    this.dispatch(message);
  }

  private dispatch(message: IncomingMessage): void {
    const { sidebar, reactions, effects, notifier, settings } = this.deps;
    switch (message.action) {
      case "video_operation":
        // 届いた操作をなぞるのではなく、操作を当てた後の再生状態へ合わせる。
        if (isNavHint(message.operation)) {
          this.engine.remoteHint(message.operation, message.option.part_id);
        }
        if (message.state) this.engine.remoteState(message.state);
        break;
      case "op_result":
        this.engine.ack(
          message.op_id,
          message.status,
          message.reason,
          message.state,
        );
        break;
      case "pong":
        this.clock.addSample(message.client_time, message.server_time);
        this.engine.pong(message.rev);
        break;
      case "create":
        this.enterRoom(message);
        this._isHost = true;
        // 作った本人のプレイヤーが基準。合わせ直さずに始める。
        this.startSync(message, false);
        this.deps.stats.roomCreated();
        this.startHeartbeat();
        sidebar.showSharePanel();
        if (message.fixed_room) {
          notifier.success(`「${message.fixed_room.name}」に読み込みました`);
          sidebar.addHistory({
            direction: "system",
            icon: "party",
            label: "常設ルームに読み込みました",
          });
        } else {
          notifier.success("ルームの作成に成功しました");
          sidebar.addHistory({
            direction: "system",
            icon: "party",
            label: "ルームを作成しました",
          });
        }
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
        // ホストでも、まずルームの再生状態に合わせる（切断の間にほかの人が操作している）。
        this.startSync(message, true);
        if (this._isHost) this.startHeartbeat();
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
        } else if (message.message_type === "failed_load") {
          this.handleLoadFailed();
        } else if (message.message_type === "failed_create") {
          this.handleCreateLimited();
        } else if (message.message_type === "failed_join") {
          // 入ろうとした · 戻ろうとしたルームがもう無いか、満員。サーバが続けて接続を閉じるが、入り直さない。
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
      case "room_moved":
        this.handleRoomMoved(message);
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
      case "sync_response":
        // サーバーが持つ再生状態の答え（`rev` が手元より新しければ当たる）。前の版の backend は、
        // 旧版のホストの答え（`state` が無い）も中継してくることがある（デプロイの途中だけ）。
        if (message.state) this.engine.remoteState(message.state);
        break;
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
        if (!settings.current().hideEffect && isEffect(message.effect_type)) {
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
    fixed_room,
  }: CreateEvent | JoinEvent): void {
    const { sidebar } = this.deps;
    this._roomId = room_id;
    this.resumeToken = resume_token ?? null;
    this.joined = true;
    this.startConnectionTracking();
    sidebar.setSelfUserId(user.user_id);
    sidebar.setFixedRoom(fixed_room ?? null);
    sidebar.setShareLink(this.deps.shareLinkFor(room_code));
    sidebar.setJoined(true);
    sidebar.setConnectionStatus("connected");
  }

  private handleRoomDeleted(): void {
    this.closeQuietly();
    this.deps.notifier.alert("ルームが削除されました");
    this.deps.sidebar.resetToCreate();
  }

  /** 接続を閉じて、入室前に戻る（切断の知らせ · 再接続はしない）。 */
  private closeQuietly(): void {
    this.intentionalTeardown = true;
    this.joined = false;
    this.resetRoomState();
    this.deps.client.close();
  }

  /**
   * 常設ルームに別の作品が読み込まれ、この集まりは閉じる。知らせを出してから、新しい集まりの
   * 再生ページへ移る。続けて届く `room_deleted` は、もう入室していないので読まない。
   */
  private handleRoomMoved(message: RoomMovedEvent): void {
    const { notifier, sidebar } = this.deps;
    this.closeQuietly();
    const what = message.title ? `「${message.title}」` : "別の作品";
    const label = `『${message.user.user_name}』さんが${what}を常設ルームに読み込みました`;
    sidebar.addHistory({
      direction: "system",
      icon: "party",
      label,
      user: message.user.user_name,
      userIcon: message.user.user_icon,
    });
    const { moveTo } = this.deps;
    if (!moveTo || !isStreamingService(message.service)) {
      notifier.alert(label);
      sidebar.resetToCreate();
      return;
    }
    notifier.info(`${label}。移動します`);
    const move: RoomMove = {
      service: message.service,
      partId: message.part_id,
      roomId: message.room_id,
    };
    this.cancelMove();
    this.moveTimer = window.setTimeout(() => {
      this.moveTimer = null;
      moveTo(move);
    }, RoomSession.MOVE_DELAY_MS);
  }

  /**
   * 常設ルームの新しい集まりへ移るのをやめる（待っている間に、別のルームを作った · 入った ·
   * 再生ページを離れた）。待っていたら true。サイドバーを作成画面へ戻すのは呼び出し側。
   */
  cancelMove(): boolean {
    if (this.moveTimer === null) return false;
    window.clearTimeout(this.moveTimer);
    this.moveTimer = null;
    return true;
  }

  /** 常設ルームに読み込めなかった。サーバーは続けて接続を閉じる。作成画面へ戻す。 */
  private handleLoadFailed(): void {
    const { notifier, sidebar } = this.deps;
    this.closeQuietly();
    notifier.alert(LOAD_FAILED);
    sidebar.addHistory({
      direction: "system",
      icon: "error",
      label: LOAD_FAILED,
    });
    sidebar.resetToCreate();
    sidebar.setConnectionStatus("idle");
  }

  /**
   * 接続元が作れるルームの数を超えた（backend の `ROOM_CREATION_LIMIT`）。サーバーは続けて 1008 で閉じる。
   * 接続の失敗とは言わずに、作成画面へ戻す。
   */
  private handleCreateLimited(): void {
    const { notifier, sidebar } = this.deps;
    this.closeQuietly();
    notifier.alert(CREATE_LIMITED);
    sidebar.addHistory({
      direction: "system",
      icon: "error",
      label: CREATE_LIMITED,
    });
    sidebar.resetToCreate();
    sidebar.setConnectionStatus("idle");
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

  private notifySentOperation(operation: string): void {
    if (this.operationBlocked) return;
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

/** 操作ごとの id。推測されにくさは要らない（自分の操作の結果を見分けるだけ）。 */
function randomOpId(): string {
  return typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

/** 受け付けられた操作 → 通知する操作名（`domain/history.ts` の `describeOperation`）。 */
function notificationOf(kind: OperationKind, rate: number): string | null {
  switch (kind) {
    case "playing":
      return "play";
    case "pause":
      return "stop";
    case "seek":
      return "skip";
    case "ratechange":
      return `ratechange${rate}`;
    case "next":
    case "next_thumbnail":
      return "next";
    default:
      return null;
  }
}
