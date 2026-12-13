/**
 * 手元のプレイヤーを、ルームの再生状態（サーバーが持つタイムライン）に合わせ続ける。
 *
 * 基準はホストのプレイヤーではなくサーバーの状態（`PlaybackState`）で、`rev` が大きいものだけを
 * 採る。届く順が入れ替わっても、同じものが 2 回届いても、全員が同じ状態に落ち着く。
 *
 * 操作をループさせないための約束は 2 つ。
 *
 * 1. **送るのは、プレイヤーが「前に見たとき」からも「基準」からも変わったときだけ。** 基準は
 *    ルームの状態（自分の操作が結果待ちなら、その操作を当てた後の見込み）。届いた状態を
 *    当てるとプレイヤーは基準へ近づくので、そのときのメディアイベントは何秒遅れて届いても
 *    送らない（時間の窓で見分けない）。当てようとして失敗しても、プレイヤーは前に見たときの
 *    ままなので送らない。
 * 2. **合わせ直しは、状態を見て行う。** 「届いた操作をなぞる」のではなく、`tick()` のたびに
 *    プレイヤーとタイムラインを比べ、ずれている項目だけを直す。操作を取りこぼしても、端末が
 *    遅くても、次の `tick()` で同じ所へ寄る。直らないときは間隔を空けて試す（シークを連打しない）。
 *
 * サーバーも、今の状態と同じ操作は配らない（`backend/streamer/playback.py`）ので、どこかで
 * 1 つ余計に送っても N 人へ増えない。
 *
 * DOM もタイマーも持たない。呼ぶ側（`RoomSession`）が、メディアイベントと一定間隔の `tick()` を渡す。
 */

import {
  ADOPT_TOLERANCE,
  DRIFT_TOLERANCE_PAUSED,
  DRIFT_TOLERANCE_PLAYING,
  SEEK_DETECT_PAUSED,
  SEEK_DETECT_PLAYING,
  positionAt,
  sameRate,
} from "@/domain/playback";
import type { NavHint, PlaybackState } from "@/domain/protocol";

import type { PlayerController, PlayerSnapshot } from "./ports";

/**
 * プレイヤー（video 要素）から渡すイベント。各サービスの入口（`main.ts`）は、これを全部購読して
 * `RoomSession.playerEvent` へ渡す。エンジンはイベントの中身ではなく、そのときのプレイヤーの状態を
 * 読んで判断する。`timeupdate` は `tick()` と同じ扱い。
 */
export const PLAYER_EVENTS = [
  "play",
  "playing",
  "pause",
  "seeking",
  "seeked",
  "ratechange",
  "loadeddata",
  "emptied",
  "ended",
  "waiting",
  "canplay",
  "timeupdate",
] as const;

export type PlayerEvent = (typeof PLAYER_EVENTS)[number];

/** `video_operation` の `operation`。`ended` は最後まで再生し終えた、`sync` はホストの定期報告。 */
export type OperationKind =
  | "playing"
  | "pause"
  | "seek"
  | "ratechange"
  | "ended"
  | "loaded"
  | "sync"
  | NavHint;

export interface OutgoingOperation {
  kind: OperationKind;
  /** 結果（`op_result`）を受け取るための id。定期報告には付けない。 */
  opId?: string;
  baseRev: number;
  /** プレイヤーの状態を採った時刻の見積もり（サーバー時刻 ms）。 */
  at?: number;
  fromPartId?: string;
}

export interface SyncEngineEvents {
  /** 自分の操作をサーバーが受け付けた（ほかの参加者へ配られた）。`rate` は送ったときの速度。 */
  onApplied(kind: OperationKind, rate: number): void;
  /** 自分の操作を送れないルームで操作した（一方通行のゲスト）。手元は基準へ戻す。 */
  onBlocked(): void;
  /** ルームが別の話へ移ったが、この画面では移れなかった。 */
  onFollowFailed(partId: string): void;
}

export interface SyncEngineDeps {
  player: PlayerController;
  clock: { now(): number | null; readonly synced: boolean };
  /** 単調に進む時計（ms）。 */
  mono: () => number;
  /** 操作を送る。送れなかったら（つながっていない）false。 */
  send: (operation: OutgoingOperation) => boolean;
  /** 今の再生状態をサーバーに聞く（`sync_request`）。 */
  requestState: () => void;
  newOpId: () => string;
  /** 利用者が操作した直後か（`navigator.userActivation.isActive`）。 */
  userActive: () => boolean;
  /** 自分の操作を送れないルームか（一方通行のゲスト）。 */
  blocked: () => boolean;
  isHost: () => boolean;
  events: SyncEngineEvents;
}

// --- 時間の定数（ms） ----------------------------------------------------------

/** 操作の結果を待つ上限。過ぎたら届かなかったものとして、サーバーに今の状態を聞く。 */
const ACK_TIMEOUT_MS = 5000;
/** 入室・追従・読み込み直しのあと、この間ずっと合っていたら通常に戻る。 */
const SETTLE_QUIET_MS = 1500;
/** 合わないまま（自動再生の制限など）でも、再生できるようになってからこの時間で通常に戻る。 */
const SETTLE_TIMEOUT_MS = 10_000;
/** 話が変わったあと `loadeddata` が来ないとき、再生できる状態をこの時間で信じる。 */
const LOAD_GRACE_MS = 3000;
/** 読み込み直しの直後は、話が変わるのかどうかが分かるまで合わせ直さない。 */
const RELOAD_HOLD_MS = 1000;
/** ページのルーターで移り始めてから、着かないまま諦めるまで。 */
const FOLLOW_TIMEOUT_MS = 10_000;
/** ルーターが無いとき、ページが自分で着く（話を移す操作 · 自動で次の話へ）のを待つ時間。 */
const FOLLOW_GRACE_MS = 6000;
/** 移れなかったあと、もう一度試すまで。 */
const FOLLOW_RETRY_MS = 30_000;
/** 話を移す操作を当てたあと、同じ話からの次の操作を当てない時間（2 人が同時に押すと 2 話進む）。 */
const HINT_GUARD_MS = 10_000;
/** 再生 / 停止 · 速度を当て直す間隔（倍々に延ばす）。 */
const RETRY_MS = 1000;
/**
 * 再生 / 停止の当て直しの間隔の上限。自動再生を止められた人には何度頼んでも通らず、dアニメストアでは
 * 頼むたびにプレイヤーのボタンを押すことになるので、長めに空ける（利用者が ▶ を押せば、その場で合う）。
 */
const MAX_BACKOFF_MS = 30_000;
/** シークで合わせ直したあと、次に試すまでの間隔（倍々に延ばす）。 */
const SEEK_COOLDOWN_MS = 2000;
/**
 * シークの間隔の上限。回線の詰まりが直った後も、ずれたまま待つのはここまで（利用者が自分で
 * シークして直そうとすると、ルーム全員を動かしてしまう。合わせ直しを今すぐ試させるボタンは無い）。
 * シークそのものが遅くて先読みの上限（`MAX_LEAD`）でも追い付けない端末は、何度シークしても合わず
 * 映像が止まるだけなので、`MAX_BACKOFF_MS` まで空ける。
 */
const SEEK_MAX_BACKOFF_MS = 10_000;
/** シークが終わった後、再生が進んでいるとみなす量（秒。結果を比べるまでの 300 ms で進む分の半分）。 */
const SEEK_PROGRESS_MIN = 0.15;
/** この間ずっと合っていたら、シークの間隔を元に戻す。 */
const STABLE_MS = 5000;
/** ずれがこの時間続いたら合わせ直す（一瞬の読み違いでシークしない）。 */
const DRIFT_CONFIRM_MS = 300;
/** 時計の見積もり（最初の pong）を、入室からこの時間までは待つ。 */
const CLOCK_WAIT_MS = 2000;
/** 頼んだ再生 / 停止 · 速度が、この時間たっても反映されなければ、通らなかったものとして忘れる。 */
const COMMAND_ECHO_MS = 5000;
/** 当てたシークの `seeking` とみなす時間と、位置の誤差（秒）。 */
const SEEK_ECHO_MS = 10_000;
const SEEK_ECHO_EPSILON = 0.25;
/** 当てたシークにプレイヤーが反応して起こすシーク（キーフレームへの寄せなど）とみなす時間。 */
const SEEK_REACTION_MS = 1500;
/** 続けてシークしたとき、送る間隔と、止まったとみなす時間。 */
const SEEK_MIN_INTERVAL_MS = 1000;
const SEEK_QUIET_MS = 300;
/** シークが終わってから、結果（残ったずれ）を比べるまで。 */
const SEEK_RESULT_WAIT_MS = 300;
/** サーバーに状態を聞き直す間隔の下限。 */
const STATE_REQUEST_INTERVAL_MS = 5000;

// --- そのほかの定数 ------------------------------------------------------------

/** 動画の終わりの手前（秒）。ここより先へはシークしない。 */
const END_MARGIN = 0.5;
/** ルームが動画の終わりで止まったとき、終わりまでこの秒数以内なら、止めずに再生し切る。 */
const RUN_OUT = 3;
/** シークにかかる時間の見込みの上限（秒）。 */
const MAX_LEAD = 3;
/**
 * 利用者の操作と分からない変化（自動再生 · サイト側の一時停止。PiP の窓のボタンやメディアキーも、
 * ページには利用者の操作と伝わらないことがある）を送れる量。`BUDGET` まで溜まり、
 * `BUDGET_REFILL_MS` に 1 ずつ戻る。こちらが当てた直後（`AFTER_COMMAND_MS`）の変化は、当てた状態に
 * プレイヤーが逆らっているのかもしれないので 2 つ分に数える（続けて 4 回、その後は 10 秒に 1 回）。
 * それ以外は 1 つ分（続けて 8 回、その後は 5 秒に 1 回）。プレイヤーが逆らい続けても · 勝手に
 * 切り替わり続けても、ルームへ流れる量はここで頭打ちになる。
 */
const BUDGET = 8;
const BUDGET_REFILL_MS = 5000;
const AFTER_COMMAND_MS = 10_000;

type Phase =
  // 入室していない。
  | "idle"
  // 入室 · 追従 · 読み込み直しの直後。合わせるだけで、何も送らない。
  | "settling"
  // 通常。手元の操作を送り、ずれたら合わせ直す。
  | "syncing"
  // 手元で別の話へ移った。読み込みを待って `loaded` を送り、結果を待つ。
  | "switching"
  // ルームが別の話にいる。そこへ移る。
  | "navigating";

type SettleOrigin = "join" | "follow" | "reload";

interface Observed {
  partId: string;
  paused: boolean;
  rate: number;
  /** シークしていないときに最後に見た位置と、その時刻（単調な時計）。 */
  time: number;
  at: number;
}

interface Pending {
  kind: OperationKind;
  sentAt: number;
  rate: number;
  /** 受け付けられても通知しない（利用者の操作ではなく、プレイヤーが自分で起こした変化）。 */
  silent: boolean;
}

/** 結果待ちの操作を当てた後の見込み。 */
interface Optimistic {
  partId: string;
  paused: boolean;
  rate: number;
  time: number;
  at: number;
}

interface Reference {
  partId: string;
  paused: boolean;
  rate: number;
  /** 今いるはずの位置（秒）。時計の見積もりがまだ無ければ null。 */
  position: number | null;
}

interface Command<T> {
  value: T;
  at: number;
}

interface SeekCommand extends Command<number> {
  /** このシークの `seeking` を、もう見たか。 */
  seen: boolean;
}

/** 当てたシークの結果を見るための控え。 */
interface SeekProbe {
  /** シークした先（秒）。 */
  to: number;
  /** そのシークで先へ足した時間（秒）。 */
  lead: number;
  /** シークしたときの再生状態の `rev`。途中で状態が変わったら、結果は比べられない。 */
  rev: number;
  startedAt: number;
  /** シークが終わったのを見た時刻。 */
  doneAt: number | null;
}

interface Switching {
  /** 移る前にいた話。 */
  from: string;
  /** `loaded` を送るか。一方通行のゲストは送らず、ルームが来るのを待つ。 */
  announce: boolean;
  sentOpId: string | null;
  retried: boolean;
  /**
   * 結果を待ちきれずに送り直した、前の `loaded`。結果が遅れただけで成立していたら（サーバーが遅い）、
   * 送り直した方は「もう移っている」（`noop`）になる。前の方の結果で、話を移した本人だと分かる。
   */
  retriedOpId: string | null;
}

interface Navigation {
  to: string;
  since: number;
  started: boolean;
  /** ページのルーターで移り始められたか。答えを待っている間は null。 */
  routed: boolean | null;
  /** 移れなかったあと、最初からやり直す時刻。 */
  restartAt: number | null;
}

export class SyncEngine {
  private readonly deps: SyncEngineDeps;

  private phase: Phase = "idle";
  private phaseSince = 0;
  private startedAt = 0;
  private evaluating = false;

  private target: PlaybackState | null = null;
  private observed: Observed | null = null;
  private readonly pending = new Map<string, Pending>();
  private optimistic: Optimistic | null = null;

  // プレイヤーへ頼んで、まだ反映されていない値。基準が変わった後に遅れて反映されても、手元の
  // 操作と取り違えない。反映されたのを見たら忘れる（その後に同じ値になるのは、利用者の操作）。
  // 再生と停止は別々に覚える（再生を頼んだのが反映される前に停止も頼むと、両方が遅れて届く）。
  // 値は頼んだ時刻。
  private readonly commandedPaused = new Map<boolean, number>();
  private commandedRate: Command<number> | null = null;
  private commandedSeek: SeekCommand | null = null;
  // シークにかかる時間の見込み（秒）。その分だけ先へシークする。端末と回線で違うので、
  // シークした結果（終わった後に残ったずれ）から覚える。
  private lead = 0;
  private leadMeasured = false;
  // 先読みの上限でもシークで追い付けない端末か（シークの結果から決める）。
  private seekCantCatchUp = false;
  private seekProbe: SeekProbe | null = null;

  private toggleAttempts = 0;
  private nextToggleAt = 0;
  private nextRateAt = 0;
  private seekAttempts = 0;
  private nextSeekAt = 0;
  private driftSince: number | null = null;
  private inSyncSince: number | null = null;

  private settleOrigin: SettleOrigin = "join";
  private quietSince: number | null = null;
  private readySince: number | null = null;
  private awaitingLoad = false;
  private partChangedAt = 0;

  private switching: Switching | null = null;
  private nav: Navigation | null = null;
  private failedFollow: string | null = null;
  // 最後に当てた（か自分で押した）話を移す操作の時刻と、そのときにいた話。
  private hintAt = Number.NEGATIVE_INFINITY;
  private hintFrom: string | null = null;

  private seekDirty = false;
  // 動画の終わりにいるのを、もう見たか（`ended` を送るかどうかを決め終えた）。
  private endSeen = false;
  private lastSeekEventAt = 0;
  private lastSeekEmitAt = Number.NEGATIVE_INFINITY;

  private tokens = BUDGET;
  private tokensAt = 0;
  private lastCommandAt = Number.NEGATIVE_INFINITY;
  private lastStateRequestAt = Number.NEGATIVE_INFINITY;

  constructor(deps: SyncEngineDeps) {
    this.deps = deps;
  }

  /** 入室している間 true。 */
  get active(): boolean {
    return this.phase !== "idle";
  }

  /** 通常の状態で、結果待ちも無い（ホストが定期報告を送ってよい）か。 */
  get steady(): boolean {
    return (
      this.phase === "syncing" && this.pending.size === 0 && !this.seekDirty
    );
  }

  /** 当て終えている再生状態の `rev`（まだ無ければ 0）。 */
  get rev(): number {
    return this.target?.rev ?? 0;
  }

  /**
   * 入室した（create / join の応答）。`settle` なら、まず `state` に合わせる（その間は何も送らない）。
   * ルームを作った本人は、自分のプレイヤーが基準なので合わせない。
   */
  start(state: PlaybackState | null, options: { settle: boolean }): void {
    const now = this.deps.mono();
    this.clear();
    this.target = state;
    this.startedAt = now;
    this.tokensAt = now;
    const snapshot = this.deps.player.read();
    this.observed = snapshot ? observe(snapshot, now, null) : null;
    if (options.settle) this.enterSettling(now, "join");
    else this.setPhase("syncing", now);
    this.evaluate();
  }

  /** 退室した · 接続が切れた。戻ったら `start()` からやり直す。 */
  stop(): void {
    this.clear();
    this.phase = "idle";
  }

  /** サーバーから再生状態が届いた（配信 · 問い合わせの応答）。 */
  remoteState(state: PlaybackState): void {
    if (this.phase === "idle") return;
    this.adopt(state);
    this.evaluate();
  }

  /** 自分の操作の結果（`op_result`）。 */
  ack(
    opId: string,
    status: "applied" | "noop" | "rejected",
    reason: string,
    state: PlaybackState | null,
  ): void {
    if (this.phase === "idle") return;
    const now = this.deps.mono();
    const sent = this.pending.get(opId);
    this.pending.delete(opId);
    if (this.pending.size === 0) this.optimistic = null;
    if (state) this.adopt(state);
    if (sent) {
      if (status === "applied") {
        if (!sent.silent) this.deps.events.onApplied(sent.kind, sent.rate);
      } else if (reason === "one_way") this.deps.events.onBlocked();
    }
    const switching = this.switching;
    if (
      switching &&
      (switching.sentOpId === opId || switching.retriedOpId === opId)
    ) {
      // 同じ接続の結果は送った順に届くので、前の `loaded` の結果が先に来る。
      if (status === "applied") this.becomeLeader(now);
      // 先に誰かが同じ話へ移していた（noop）か、ルームは別の話へ行った（rejected）。合わせる側になる。
      else this.enterSettling(now, "follow");
    }
    this.evaluate();
  }

  /** `pong` に載っていた今の `rev`。手元より進んでいたら、取りこぼした状態を聞き直す。 */
  pong(rev: number): void {
    if (this.phase === "idle") return;
    if (rev > this.rev) this.requestState(this.deps.mono());
  }

  /**
   * ほかの参加者の、話を移す操作（dアニメストアの「次の話」）。送り主と同じ話（`partId`）にいる
   * ときだけ当てる。合わせている途中 · 話を移している途中でも当てる（「次の話」を続けて押した人の
   * 2 回目は、こちらが前の話を読み込んでいる間に届く。当てないと、付いていけずに読み込み直す）。
   */
  remoteHint(hint: NavHint, partId: string): void {
    if (this.phase === "idle") return;
    const now = this.deps.mono();
    const snapshot = this.deps.player.read();
    if (!snapshot || snapshot.partId !== partId) return;
    if (this.hintedFrom(partId, now)) return;
    if (this.deps.player.applyHint(hint)) this.noteHint(partId, now);
  }

  /** `partId` の話からの操作を、当てたばかりか（2 人が同時に押した 2 通目）。 */
  private hintedFrom(partId: string, now: number): boolean {
    return this.hintFrom === partId && now - this.hintAt < HINT_GUARD_MS;
  }

  private noteHint(partId: string, now: number): void {
    this.hintAt = now;
    this.hintFrom = partId;
  }

  /** 利用者が、話を移す操作をした（dアニメストアの「次の話」のボタン）。 */
  localHint(hint: NavHint): void {
    if (this.phase === "idle") return;
    const now = this.deps.mono();
    const snapshot = this.deps.player.read();
    if (!snapshot) return;
    // ページはもう移り始めている。ほかの人の同じ操作が続けて届いても、もう 1 話は進まない。
    this.noteHint(snapshot.partId, now);
    if (this.deps.blocked()) {
      // ルームが来なければ `switching` が元の話へ戻す。
      return;
    }
    const opId = this.deps.newOpId();
    const sent = this.deps.send({
      kind: hint,
      opId,
      baseRev: this.rev,
      at: this.deps.clock.now() ?? undefined,
    });
    if (!sent) return;
    this.pending.set(opId, {
      kind: hint,
      sentAt: now,
      rate: snapshot.rate,
      silent: false,
    });
    this.optimistic ??= optimisticOf(snapshot, now);
  }

  /** ホストの定期報告。通常の状態で、ルームと同じ話にいるときだけ送る。 */
  heartbeat(): void {
    if (!this.steady) return;
    const snapshot = this.deps.player.read();
    if (!snapshot) return;
    if (!this.target) {
      // 再生状態の無いルーム（更新していない拡張機能が作り、最初の報告の前に抜けた）のホストになった。
      // 誰の操作も「基準と違う」と言えないので、このままでは誰も何も送らない。自分のプレイヤーから
      // タイムラインを始めてもらう（サーバーの `_begin`）。できた状態は結果で受け取る。
      this.emit("sync", snapshot, this.deps.mono(), { silent: true });
      return;
    }
    if (snapshot.partId !== this.target.part_id) return;
    this.deps.send({
      kind: "sync",
      baseRev: this.rev,
      at: this.deps.clock.now() ?? undefined,
    });
  }

  playerEvent(event: PlayerEvent): void {
    if (this.phase === "idle") return;
    this.evaluate(event);
  }

  tick(): void {
    this.evaluate();
  }

  // --- 中心 -------------------------------------------------------------------

  private evaluate(event?: PlayerEvent): void {
    // プレイヤーを動かすと、その場でページの処理が走って戻ってくることがある。
    if (this.phase === "idle" || this.evaluating) return;
    this.evaluating = true;
    try {
      this.step(event);
    } finally {
      this.evaluating = false;
    }
  }

  private step(event?: PlayerEvent): void {
    const now = this.deps.mono();
    this.expirePending(now);
    const snapshot = this.deps.player.read();
    if (!snapshot) {
      this.readySince = null;
      return;
    }
    this.observed ??= observe(snapshot, now, null);
    this.trackPart(snapshot, now);
    this.trackLoad(snapshot, now, event);
    this.measureSeek(snapshot, now);
    switch (this.phase) {
      case "syncing":
        this.detectLocal(snapshot, now, event);
        if (this.pending.size === 0 && !this.seekDirty) {
          this.reconcile(snapshot, now);
        }
        break;
      case "settling":
        this.settle(snapshot, now);
        break;
      case "switching":
        this.continueSwitch(snapshot, now);
        break;
      case "navigating":
        this.continueNavigation(now);
        break;
    }
    this.forgetLanded(snapshot);
    if (!snapshot.ended) this.endSeen = false;
    this.observed = observe(snapshot, now, this.observed);
  }

  /** `paused` にするよう頼んで、まだ反映されていないか（頼んでから `COMMAND_ECHO_MS` の間）。 */
  private awaitingToggle(paused: boolean, now: number): boolean {
    const at = this.commandedPaused.get(paused);
    return at !== undefined && now - at < COMMAND_ECHO_MS;
  }

  /** 頼んだ再生 / 停止 · 速度が反映されていたら、頼んだことを忘れる。 */
  private forgetLanded(snapshot: PlayerSnapshot): void {
    this.commandedPaused.delete(snapshot.paused);
    if (
      this.commandedRate &&
      sameRate(this.commandedRate.value, snapshot.rate)
    ) {
      this.commandedRate = null;
    }
  }

  // --- 状態の受け取り ---------------------------------------------------------

  private adopt(state: PlaybackState): void {
    if (this.target && state.rev <= this.target.rev) return;
    this.target = state;
    this.resetBackoff();
  }

  private resetBackoff(): void {
    this.seekCantCatchUp = false;
    this.toggleAttempts = 0;
    this.nextToggleAt = 0;
    this.nextRateAt = 0;
    this.seekAttempts = 0;
    this.nextSeekAt = 0;
    // 新しい状態には、ずれが続くのを待たずに合わせる。
    this.driftSince = Number.NEGATIVE_INFINITY;
  }

  private expirePending(now: number): void {
    let expired = false;
    for (const [opId, sent] of this.pending) {
      if (now - sent.sentAt < ACK_TIMEOUT_MS) continue;
      this.pending.delete(opId);
      expired = true;
      const switching = this.switching;
      if (switching?.sentOpId !== opId) continue;
      // 話を移した `loaded` が届かなかった。ルームがまだ元の話にいるなら、もう一度だけ送る。
      if (!switching.retried && this.target?.part_id === switching.from) {
        switching.retriedOpId = opId;
        switching.sentOpId = null;
        switching.retried = true;
      } else {
        this.enterSettling(now, "follow");
      }
    }
    if (!expired) return;
    if (this.pending.size === 0) this.optimistic = null;
    this.requestState(now);
  }

  private requestState(now: number): void {
    if (now - this.lastStateRequestAt < STATE_REQUEST_INTERVAL_MS) return;
    this.lastStateRequestAt = now;
    this.deps.requestState();
  }

  /** 手元の変化と比べる基準。結果待ちの操作があれば、それを当てた後の見込み。 */
  private reference(now: number): Reference | null {
    const optimistic = this.optimistic;
    if (optimistic && this.pending.size > 0) {
      return {
        partId: optimistic.partId,
        paused: optimistic.paused,
        rate: optimistic.rate,
        position: optimistic.paused
          ? optimistic.time
          : optimistic.time + ((now - optimistic.at) / 1000) * optimistic.rate,
      };
    }
    const target = this.target;
    if (!target) return null;
    const serverNow = this.deps.clock.now();
    return {
      partId: target.part_id,
      paused: target.paused,
      rate: target.rate,
      position:
        serverNow === null
          ? target.paused
            ? target.time
            : null
          : positionAt(target, serverNow),
    };
  }

  // --- 話の切り替え -----------------------------------------------------------

  private trackPart(snapshot: PlayerSnapshot, now: number): void {
    const observed = this.observed;
    const target = this.target;
    if (!observed || !target) return;
    if (snapshot.partId !== observed.partId) {
      // 新しい話の映像が読み込まれるまで、前の話の video を信じない。
      this.awaitingLoad = true;
      this.partChangedAt = now;
      this.readySince = null;
      if (snapshot.partId === target.part_id) {
        this.enterSettling(now, "follow");
        return;
      }
      const own =
        this.phase === "syncing" ||
        this.phase === "switching" ||
        (this.phase === "settling" && this.settleOrigin === "reload") ||
        // 話を移す操作（自分で押した · 届いたものを当てた）で移った。
        now - this.hintAt < FOLLOW_GRACE_MS;
      if (!own) {
        // 入室 · 追従の途中で、ルームとは別の話へ行った。
        this.beginNavigation(target.part_id, now);
        return;
      }
      // 手元で話を変えた（利用者が選んだ · 自動で次の話へ進んだ · 届いた「次の話」を当てた）。
      // 続けて話を変えたら、移る前の話は最初のまま。ただし `loaded` を送った後なら、送った話から
      // 移ることになる（その `loaded` が通らなければ、次の `loaded` も通らずルームへ戻る）。
      if (!this.switching || this.switching.sentOpId !== null) {
        this.switching = {
          from: observed.partId,
          announce: true,
          sentOpId: null,
          retried: false,
          retriedOpId: null,
        };
      }
      this.switching.announce = !this.deps.blocked();
      this.setPhase("switching", now);
      return;
    }
    if (snapshot.partId === target.part_id) {
      // ルームの方が、こちらのいる話へ来た。
      if (this.phase === "navigating") this.enterSettling(now, "follow");
      else if (this.phase === "switching" && !this.switching?.sentOpId) {
        this.enterSettling(now, "follow");
      }
      return;
    }
    // ルームは別の話にいる。自分が移している途中なら、その結果を待つ。
    if (this.phase === "switching") return;
    if (this.phase === "navigating" && this.nav?.to === target.part_id) return;
    this.beginNavigation(target.part_id, now);
  }

  /** 映像が読み込まれたかを追う。読み込み直されたら、通常の状態から合わせ直しへ戻る。 */
  private trackLoad(
    snapshot: PlayerSnapshot,
    now: number,
    event?: PlayerEvent,
  ): void {
    if (
      this.phase === "syncing" &&
      (event === "emptied" || event === "loadeddata")
    ) {
      // 同じ話のまま映像が読み込み直された（か、これから話が変わる）。読み込み直後に
      // プレイヤーが自分で起こす再生やシークを、利用者の操作として送らない。
      this.enterSettling(now, "reload");
    }
    // 話が変わったのを初めて見た周の `loadeddata` も、新しい話のもの（`trackPart` の後に見る）。
    if (event === "loadeddata") this.awaitingLoad = false;
    if (event === "emptied") this.readySince = null;
    // シーク中は、移った先の映像をまだ持たないことがある（Chrome は readyState を下げる）。
    // 読み込み直しではないので、シークの前の判断のままにする（合わせ直しの間隔も戻さない）。
    else if (snapshot.seeking) return;
    const ready =
      snapshot.ready &&
      (!this.awaitingLoad || now - this.partChangedAt >= LOAD_GRACE_MS);
    if (!ready) {
      this.readySince = null;
    } else if (this.readySince === null) {
      this.readySince = now;
      // 読み込み中に頼んだ再生は通らないことがある。読み込めたところから数え直す。
      this.resetBackoff();
    }
  }

  private continueSwitch(snapshot: PlayerSnapshot, now: number): void {
    const switching = this.switching;
    const target = this.target;
    if (!switching || !target) return;
    if (switching.sentOpId !== null) return;
    if (!switching.announce || this.deps.blocked()) {
      // 一方通行のゲスト。ホストも同じ話へ進むのを待ち、来なければルームの話へ戻る。
      if (now - this.phaseSince < FOLLOW_GRACE_MS) return;
      this.deps.events.onBlocked();
      this.beginNavigation(target.part_id, now);
      return;
    }
    if (this.readySince === null) return;
    const opId = this.emit("loaded", snapshot, now, {
      fromPartId: switching.from,
    });
    if (opId) switching.sentOpId = opId;
  }

  /**
   * 自分の `loaded` でルームが移った。結果を待つ間にプレイヤーが進めたこと（自動再生 · 視聴履歴の
   * 位置への移動）を、移した本人の状態としてルームへ知らせる。利用者の操作ではないので、
   * 「再生」「スキップ」の通知は出さない。
   */
  private becomeLeader(now: number): void {
    this.switching = null;
    this.setPhase("syncing", now);
    const snapshot = this.deps.player.read();
    const target = this.target;
    if (!snapshot || !target || snapshot.partId !== target.part_id) return;
    if (snapshot.ended) return;
    if (snapshot.paused !== target.paused) {
      this.emit(snapshot.paused ? "pause" : "playing", snapshot, now, {
        silent: true,
      });
    }
    const serverNow = this.deps.clock.now();
    const expected =
      target.paused || serverNow === null
        ? target.time
        : positionAt(target, serverNow);
    const detect = snapshot.paused ? SEEK_DETECT_PAUSED : SEEK_DETECT_PLAYING;
    if (Math.abs(snapshot.time - expected) > detect) {
      this.emit("seek", snapshot, now, { silent: true });
    }
  }

  private beginNavigation(to: string, now: number): void {
    this.switching = null;
    this.nav = {
      to,
      since: now,
      started: false,
      routed: null,
      restartAt: null,
    };
    this.setPhase("navigating", now);
  }

  private continueNavigation(now: number): void {
    const nav = this.nav;
    if (!nav) return;
    if (nav.restartAt !== null) {
      if (now >= nav.restartAt) this.beginNavigation(nav.to, now);
      return;
    }
    if (!nav.started) {
      nav.started = true;
      if (now - this.hintAt < FOLLOW_GRACE_MS) {
        // 話を移す操作を当てたばかり。ページが自分で着くのを待つ。
        nav.routed = false;
        return;
      }
      this.deps.player.navigate(nav.to).then(
        (routed) => {
          nav.routed = routed;
        },
        () => {
          nav.routed = false;
        },
      );
      return;
    }
    const waited = now - nav.since;
    if (nav.routed === null && waited < FOLLOW_TIMEOUT_MS) return;
    if (waited < (nav.routed ? FOLLOW_TIMEOUT_MS : FOLLOW_GRACE_MS)) return;
    // 着けなかった。ゲストは読み込み直して入り直す。ホストは読み込み直すと権限を失うので移らない。
    nav.restartAt = now + FOLLOW_RETRY_MS;
    if (!this.deps.isHost() && this.deps.player.reloadTo(nav.to)) return;
    if (this.failedFollow !== nav.to) {
      this.failedFollow = nav.to;
      this.deps.events.onFollowFailed(nav.to);
    }
  }

  // --- 手元の操作を見つけて送る -----------------------------------------------

  private detectLocal(
    snapshot: PlayerSnapshot,
    now: number,
    event?: PlayerEvent,
  ): void {
    const observed = this.observed;
    if (!observed || !this.target) return;
    if (snapshot.partId !== this.target.part_id) return;
    if (event === "seeking") this.noteSeek(snapshot, now, observed);
    if (snapshot.ended) {
      // 終わりへ飛んだ（シークバーを右端まで動かした）のは、シークとして送る。再生して着いたのは
      // `ended`。どちらでも、止まったことを `pause` としては送らない。
      if (this.seekDirty) this.flushSeek(snapshot, now);
      else this.reportEnded(snapshot, now);
      return;
    }

    if (
      snapshot.paused !== observed.paused &&
      snapshot.paused !== this.reference(now)?.paused &&
      !this.awaitingToggle(snapshot.paused, now)
    ) {
      this.tryEmit(snapshot.paused ? "pause" : "playing", snapshot, now);
    }

    const reference = this.reference(now);
    if (
      snapshot.rate > 0 &&
      snapshot.rate !== observed.rate &&
      reference !== null &&
      !sameRate(snapshot.rate, reference.rate) &&
      !echoes(this.commandedRate, now, (value) =>
        sameRate(value, snapshot.rate),
      )
    ) {
      this.tryEmit("ratechange", snapshot, now);
    }

    this.flushSeek(snapshot, now);
  }

  /**
   * 最後まで再生し終えた。サーバーは動画の長さを知らないので、知らせてタイムラインを終わりで
   * 止めてもらう（タイムラインも終わりに来ているときだけ成立する。最初の 1 人の分で止まる）。
   * 止まって終わるのは操作ではないので、`pause` としては送らない。
   */
  private reportEnded(snapshot: PlayerSnapshot, now: number): void {
    // 送るかどうかは、終わりに着いたときに 1 回だけ決める。止まっていたルームが後から再生に
    // 変わっても（見終えた誰かが再生を押した）、送り直さない（その再生を止めてしまう）。
    if (snapshot.seeking || this.endSeen) return;
    this.endSeen = true;
    if (this.deps.blocked() || this.reference(now)?.paused !== false) return;
    this.emit("ended", snapshot, now, { silent: true });
  }

  /** `seeking` が、利用者のシークかどうかを見る。 */
  private noteSeek(
    snapshot: PlayerSnapshot,
    now: number,
    observed: Observed,
  ): void {
    const commanded = this.commandedSeek;
    if (commanded) {
      const age = now - commanded.at;
      // こちらが当てたシーク。1 回見た後に同じ所へ飛んだのは、利用者の操作なら手元の操作
      // （当てたシークの 5 秒後に「5 秒戻る」を押すと、同じ所に着く）。
      if (
        age < SEEK_ECHO_MS &&
        Math.abs(snapshot.time - commanded.value) <= SEEK_ECHO_EPSILON &&
        !(commanded.seen && this.deps.userActive())
      ) {
        commanded.seen = true;
        return;
      }
      // 当てたシークへのプレイヤーの反応（キーフレームへの寄せなど）。
      if (age < SEEK_REACTION_MS && !this.deps.userActive()) return;
    }
    const detect = snapshot.paused ? SEEK_DETECT_PAUSED : SEEK_DETECT_PLAYING;
    // 前に見た位置から、そのまま再生していれば居るはずの範囲。ここから出ていなければ、
    // シークではなく再生の続き（読み込み待ちの隙間を飛ばす小さなシークも含む）。
    const low = observed.time;
    const high = observed.paused
      ? observed.time
      : observed.time + ((now - observed.at) / 1000) * observed.rate;
    const jump =
      snapshot.time < low
        ? low - snapshot.time
        : snapshot.time > high
          ? snapshot.time - high
          : 0;
    if (jump <= detect) return;
    if (this.nearReference(snapshot, now)) return;
    this.seekDirty = true;
    this.lastSeekEventAt = now;
  }

  private nearReference(snapshot: PlayerSnapshot, now: number): boolean {
    const position = this.reference(now)?.position ?? null;
    if (position === null) return false;
    const detect = snapshot.paused ? SEEK_DETECT_PAUSED : SEEK_DETECT_PLAYING;
    return Math.abs(snapshot.time - position) <= detect;
  }

  /** シークバーを動かしている間は `seeking` が続く。最初の 1 回と、止まった後の 1 回を送る。 */
  private flushSeek(snapshot: PlayerSnapshot, now: number): void {
    if (!this.seekDirty) return;
    const spaced = now - this.lastSeekEmitAt >= SEEK_MIN_INTERVAL_MS;
    const stopped = now - this.lastSeekEventAt >= SEEK_QUIET_MS;
    if (!spaced && !stopped) return;
    this.seekDirty = false;
    if (this.nearReference(snapshot, now)) return;
    if (this.tryEmit("seek", snapshot, now)) this.lastSeekEmitAt = now;
  }

  private tryEmit(
    kind: OperationKind,
    snapshot: PlayerSnapshot,
    now: number,
  ): boolean {
    if (this.deps.blocked()) {
      // 送らない。結果待ちが無いので、この後の合わせ直しが手元を基準へ戻す。
      this.deps.events.onBlocked();
      const commanded = this.commandedSeek;
      const reaction =
        commanded !== null && now - commanded.at < SEEK_REACTION_MS;
      if (kind === "seek" && this.deps.userActive() && !reaction) {
        // 利用者が動かした分は、合わせ直しの失敗ではない。間隔を空けずにすぐ戻す（何度か触ると、
        // ルームと違う場面に取り残される）。再生 / 停止は戻さない（逆らうプレイヤーと連打になる）。
        // 当てたシークの直後に起きたもの（プレイヤーがキーフレームへ寄せ直す）は、利用者の操作の
        // 直後でも除く（戻すたびにまた寄せて、シークが続く）。
        this.seekAttempts = 0;
        this.nextSeekAt = 0;
        this.driftSince = Number.NEGATIVE_INFINITY;
      }
      return false;
    }
    if (!this.deps.userActive()) {
      const cost = now - this.lastCommandAt < AFTER_COMMAND_MS ? 2 : 1;
      if (!this.takeTokens(now, cost)) return false;
    }
    return this.emit(kind, snapshot, now) !== null;
  }

  private takeTokens(now: number, cost: number): boolean {
    const refilled = Math.floor((now - this.tokensAt) / BUDGET_REFILL_MS);
    if (refilled > 0) {
      this.tokens = Math.min(BUDGET, this.tokens + refilled);
      this.tokensAt += refilled * BUDGET_REFILL_MS;
    }
    if (this.tokens < cost) return false;
    this.tokens -= cost;
    return true;
  }

  private emit(
    kind: OperationKind,
    snapshot: PlayerSnapshot,
    now: number,
    {
      fromPartId,
      silent = false,
    }: { fromPartId?: string; silent?: boolean } = {},
  ): string | null {
    const opId = this.deps.newOpId();
    const sent = this.deps.send({
      kind,
      opId,
      baseRev: this.rev,
      at: this.deps.clock.now() ?? undefined,
      ...(fromPartId === undefined ? {} : { fromPartId }),
    });
    if (!sent) return null;
    const reference = this.reference(now);
    this.pending.set(opId, { kind, sentAt: now, rate: snapshot.rate, silent });
    this.optimistic = optimisticOf(snapshot, now);
    // 再生 / 停止では、サーバーはルームから離れた位置を採らない（`playback.py` の `_toggle`）。
    // 見込みの位置もルームのままにして、同時に起きたシーク（見終えた動画の再生は頭へ戻る）を
    // 手元の操作として見つけられるようにする。
    if (
      (kind === "playing" || kind === "pause") &&
      reference !== null &&
      reference.position !== null &&
      Math.abs(snapshot.time - reference.position) > ADOPT_TOLERANCE
    ) {
      this.optimistic.time = reference.position;
    }
    return opId;
  }

  // --- 合わせ直し -------------------------------------------------------------

  /** プレイヤーをルームの状態へ寄せる。もう合っていれば true。 */
  private reconcile(snapshot: PlayerSnapshot, now: number): boolean {
    const target = this.target;
    const { player } = this.deps;
    // 別の話の位置を、今の動画に当てない。
    if (!target || snapshot.partId !== target.part_id) return false;
    // ルームは動画の終わりで止まった（先に見終えた人がいる）。こちらもすぐ見終えるので、止めずに
    // 再生し切る（止めると、ページが次の話へ自動で進まなくなる）。
    if (runningOut(snapshot, target)) return true;
    let inSync = true;

    if (!sameRate(snapshot.rate, target.rate)) {
      inSync = false;
      if (now >= this.nextRateAt) {
        this.nextRateAt = now + RETRY_MS;
        this.commandedRate = { value: target.rate, at: now };
        this.lastCommandAt = now;
        player.setRate(target.rate);
      }
    }

    // 最後まで再生し終えた動画は、再生させない（頭から始まってしまう）。
    const finished = snapshot.ended && !target.paused;
    if (snapshot.paused !== target.paused && !finished) {
      inSync = false;
      // 前に頼んだ同じ操作が、まだ反映されるかもしれない間は重ねて頼まない。遅い端末で 2 回目が
      // 遅れて届くと、間に利用者がした操作を打ち消す（dアニメストアのボタンは押すたびに切り替わる
      // ので、重ねて押すと元に戻る）。
      if (
        now >= this.nextToggleAt &&
        !this.awaitingToggle(target.paused, now)
      ) {
        this.nextToggleAt =
          now + Math.min(RETRY_MS * 2 ** this.toggleAttempts, MAX_BACKOFF_MS);
        this.toggleAttempts += 1;
        this.commandedPaused.set(target.paused, now);
        this.lastCommandAt = now;
        if (target.paused) player.pause();
        else player.play();
      }
    } else {
      if (this.toggleAttempts > 0) {
        // 再生 / 停止がやっと合った（自動再生を止められていた人が自分で押した、など）。
        // 待たせていた位置の合わせ直しを、すぐに試す。
        this.seekAttempts = 0;
        this.nextSeekAt = 0;
        this.driftSince = Number.NEGATIVE_INFINITY;
      }
      this.toggleAttempts = 0;
      this.nextToggleAt = 0;
    }
    // 再生できずに止まったままの間は、進んでいくタイムラインをシークで追い掛けない。
    if (stuckPaused(snapshot, target, this.toggleAttempts)) return false;
    // 止めるように頼んだのがまだ反映されていない。止まってから位置を合わせる。
    if (target.paused && !snapshot.paused) return false;

    return this.reconcilePosition(snapshot, now, target) && inSync;
  }

  private reconcilePosition(
    snapshot: PlayerSnapshot,
    now: number,
    target: PlaybackState,
  ): boolean {
    // 最後まで再生し終えた動画は、今の位置の映像を持たなくてもシークできる。
    if (!snapshot.ready && !snapshot.ended) return false;
    let expected = target.time;
    if (!target.paused) {
      const serverNow = this.deps.clock.now();
      if (serverNow === null) return false;
      // 最初の pong が届く前の見積もりは、届くまでの時間の分だけ遅れている。少し待つ。
      if (!this.deps.clock.synced && now - this.startedAt < CLOCK_WAIT_MS) {
        return false;
      }
      expected = positionAt(target, serverNow);
    }
    const end = Number.isFinite(snapshot.duration)
      ? snapshot.duration - END_MARGIN
      : Number.POSITIVE_INFINITY;
    const tolerance = target.paused
      ? DRIFT_TOLERANCE_PAUSED
      : DRIFT_TOLERANCE_PLAYING;
    // ルームはこの動画の終わり（の手前）より先にいる。終わりの手前より先へはシークしないので、
    // そこまで来ていれば合っている（再生中なら、そこから自分で見終えて次の話へ進む）。
    const beyond = expected > end;
    if (beyond) {
      if (snapshot.time >= end - tolerance) return true;
      expected = Math.max(end, 0);
    }
    if (Math.abs(snapshot.time - expected) <= tolerance) {
      this.driftSince = null;
      this.inSyncSince ??= now;
      if (now - this.inSyncSince >= STABLE_MS) {
        this.seekAttempts = 0;
        this.nextSeekAt = 0;
      }
      return true;
    }
    this.inSyncSince = null;
    if (snapshot.seeking) return false;
    this.driftSince ??= now;
    if (!target.paused && now - this.driftSince < DRIFT_CONFIRM_MS) {
      return false;
    }
    if (now < this.nextSeekAt) return false;

    // シークが終わるころにタイムラインが進んでいる分だけ、先へシークする。
    const lead = target.paused || snapshot.paused ? 0 : this.lead * target.rate;
    const to = Math.min(Math.max(expected + lead, 0), Math.max(end, 0));
    this.nextSeekAt =
      now +
      Math.min(
        SEEK_COOLDOWN_MS * 2 ** this.seekAttempts,
        this.seekCantCatchUp ? MAX_BACKOFF_MS : SEEK_MAX_BACKOFF_MS,
      );
    this.seekAttempts += 1;
    this.driftSince = null;
    this.commandedSeek = { value: to, at: now, seen: false };
    this.lastCommandAt = now;
    // 終わりの手前で止めたシークの結果は、タイムラインと比べられない。
    this.seekProbe =
      !beyond && (lead > 0 || (!target.paused && !snapshot.paused))
        ? { to, lead: this.lead, rev: target.rev, startedAt: now, doneAt: null }
        : null;
    this.deps.player.seek(to);
    return false;
  }

  /**
   * 当てたシークの結果から、シークにかかる時間の見込みを直す。
   *
   * 「タイムラインの今 + 見込み」へシークしたので、終わった後に残ったずれが、見込みの外れた分。
   * かかった時間そのものを測るより、結果を見る方が確か（イベントが遅れて届く端末でも外れない）。
   */
  private measureSeek(snapshot: PlayerSnapshot, now: number): void {
    const probe = this.seekProbe;
    const target = this.target;
    if (!probe) return;
    const comparable =
      target !== null &&
      target.rev === probe.rev &&
      !target.paused &&
      !snapshot.paused &&
      snapshot.partId === target.part_id &&
      now - probe.startedAt < SEEK_ECHO_MS;
    if (!comparable) {
      this.seekProbe = null;
      return;
    }
    if (snapshot.seeking || !snapshot.ready) return;
    probe.doneAt ??= now;
    // 再生が動き出すのを少し待ってから比べる。
    if (now - probe.doneAt < SEEK_RESULT_WAIT_MS) return;
    this.seekProbe = null;
    // 当てた先から再生が進んだ位置にいなければ、別のシーク（視聴履歴の位置へ飛ぶ · 利用者の操作）が
    // 挟まっている。その結果からは学ばない。
    const played = ((now - probe.startedAt) / 1000) * target.rate;
    if (
      snapshot.time < probe.to - SEEK_ECHO_EPSILON ||
      snapshot.time > probe.to + played + SEEK_ECHO_EPSILON
    ) {
      return;
    }
    const serverNow = this.deps.clock.now();
    if (serverNow === null) return;
    const ahead = snapshot.time - positionAt(target, serverNow);
    const needed = probe.lead - ahead;
    // 着いた後に再生は進んでいるのに、先読みの上限でも遅れて着く（回線の詰まりでは進まない）。
    this.seekCantCatchUp =
      needed > MAX_LEAD &&
      ahead < -DRIFT_TOLERANCE_PLAYING &&
      snapshot.time >= probe.to + SEEK_PROGRESS_MIN;
    const measured = Math.min(Math.max(needed, 0), MAX_LEAD);
    this.lead = this.leadMeasured ? (this.lead + measured) / 2 : measured;
    this.leadMeasured = true;
  }

  private settle(snapshot: PlayerSnapshot, now: number): void {
    // 読み込み直しの直後は、話が変わるのかどうかが分かるまで待つ（前の話の位置を当てない）。
    const holding =
      this.settleOrigin === "reload" && now - this.phaseSince < RELOAD_HOLD_MS;
    const inSync = !holding && this.reconcile(snapshot, now);
    if (this.readySince === null) {
      this.quietSince = null;
      return;
    }
    if (inSync) {
      this.quietSince ??= now;
      if (now - this.quietSince >= SETTLE_QUIET_MS) {
        this.setPhase("syncing", now);
        return;
      }
    } else {
      this.quietSince = null;
    }
    if (now - this.readySince >= SETTLE_TIMEOUT_MS) {
      this.setPhase("syncing", now);
    }
  }

  // --- 状態の切り替え ---------------------------------------------------------

  private enterSettling(now: number, origin: SettleOrigin): void {
    this.settleOrigin = origin;
    this.quietSince = null;
    this.switching = null;
    this.nav = null;
    this.seekDirty = false;
    this.resetBackoff();
    this.setPhase("settling", now);
  }

  private setPhase(phase: Phase, now: number): void {
    this.phase = phase;
    this.phaseSince = now;
    if (phase === "syncing") {
      this.nav = null;
      this.failedFollow = null;
    }
  }

  private clear(): void {
    this.target = null;
    this.observed = null;
    this.pending.clear();
    this.optimistic = null;
    this.commandedPaused.clear();
    this.commandedRate = null;
    this.commandedSeek = null;
    this.seekProbe = null;
    this.resetBackoff();
    this.inSyncSince = null;
    this.quietSince = null;
    this.readySince = null;
    this.awaitingLoad = false;
    this.switching = null;
    this.nav = null;
    this.failedFollow = null;
    this.hintAt = Number.NEGATIVE_INFINITY;
    this.hintFrom = null;
    this.seekDirty = false;
    this.endSeen = false;
    this.lastSeekEmitAt = Number.NEGATIVE_INFINITY;
    this.tokens = BUDGET;
    this.lastCommandAt = Number.NEGATIVE_INFINITY;
    this.lastStateRequestAt = Number.NEGATIVE_INFINITY;
  }
}

/** 終わりで止まったルームに、再生したまま追い付くところか。 */
function runningOut(snapshot: PlayerSnapshot, target: PlaybackState): boolean {
  return (
    target.paused &&
    !snapshot.paused &&
    Number.isFinite(snapshot.duration) &&
    target.time >= snapshot.duration - END_MARGIN &&
    snapshot.time >= snapshot.duration - RUN_OUT
  );
}

/** 再生を頼んでも始まらない（自動再生の制限など）まま、止まっているか。 */
function stuckPaused(
  snapshot: PlayerSnapshot,
  target: PlaybackState,
  attempts: number,
): boolean {
  return snapshot.paused && !target.paused && !snapshot.ended && attempts >= 2;
}

function observe(
  snapshot: PlayerSnapshot,
  now: number,
  previous: Observed | null,
): Observed {
  // シーク中の位置は、もう移った先を指している。シークの前に見た位置を残して、
  // 遅れて届く `seeking` で「どこから飛んだか」が分かるようにする。
  const keep = snapshot.seeking && previous !== null;
  return {
    partId: snapshot.partId,
    paused: snapshot.paused,
    rate: snapshot.rate,
    time: keep ? previous.time : snapshot.time,
    at: keep ? previous.at : now,
  };
}

function optimisticOf(snapshot: PlayerSnapshot, now: number): Optimistic {
  return {
    partId: snapshot.partId,
    paused: snapshot.paused,
    rate: snapshot.rate,
    time: snapshot.time,
    at: now,
  };
}

/** `command` で頼んだ値が、いま反映されたところか。 */
function echoes<T>(
  command: Command<T> | null,
  now: number,
  matches: (value: T) => boolean,
): boolean {
  return (
    command !== null &&
    now - command.at < COMMAND_ECHO_MS &&
    matches(command.value)
  );
}
