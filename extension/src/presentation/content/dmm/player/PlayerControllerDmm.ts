import type { ActionGuard } from "@/application/ActionGuard";
import type { PlayerController } from "@/application/ports";
import type { PlayerOption, SyncOption } from "@/domain/protocol";

import { getParam } from "../../dom/utils";
import { PLAYBACK_PATH } from "../paths";

/**
 * DMM TV のプレイヤーを駆動する {@link PlayerController}。主プレイヤーは標準の video
 * （MSE の blob）なので、コントロールをクリックせず video を直接操作する。
 */

// 作品ページなどの装飾用の video を拾わないよう、主プレイヤーの目印だけを見る。
const VIDEO_SELECTORS = [
  'video[aria-label="OnDemandPlayerV2"]',
  "#vodWrapper video",
];

const TITLE_SELECTORS = {
  // 上部コントローラの話数名。無ければプレイヤーの下の作品情報の見出し。
  episode: ['[class~="grid-area-title"]', '#detail-header [role="heading"]'],
  // 作品情報の 1 行目の作品名。
  series: ["#detail-header span.mr-xs"],
};

/** Chrome が受け付ける playbackRate の上限。 */
const MAX_PLAYBACK_RATE = 16;

/** `season/content`（どちらも英数字の id）。他の参加者から届く値なので、形を確かめてから URL に使う。 */
const PART_ID_PATTERN = /^[\w-]+(?:\/[\w-]+)?$/;

// 話が変わった直後は、まだ前の話にいる人の操作で引き戻されないようにする猶予。
const EPISODE_CHANGE_GRACE_MS = 10_000;
// 別の話へ移り始めてから、着かないまま諦めるまで。
const FOLLOW_TIMEOUT_MS = 10_000;
// 入室・追従のあと、基準の状態を当てるまで自分の操作を送らない時間の上限。
const SETTLE_TIMEOUT_MS = 10_000;
// video がこれ以上なら、届いた状態をすぐ当てられる（HAVE_CURRENT_DATA）。
const READY_STATE_CURRENT_DATA = 2;

function isNotAllowed(error: unknown): boolean {
  return error instanceof DOMException && error.name === "NotAllowedError";
}

export function findDmmVideo(): HTMLVideoElement | null {
  for (const selector of VIDEO_SELECTORS) {
    const el = document.querySelector<HTMLVideoElement>(selector);
    if (el) return el;
  }
  return null;
}

/** part_id。再生ページは season と content の両方で決まるので `season/content` にする。 */
export function dmmPartId(): string {
  const season = getParam("season");
  const content = getParam("content") ?? "";
  return season ? `${season}/${content}` : content;
}

/** `playbackUrl` のパスとクエリだけ（ページのルーターに渡す形）。 */
export function playbackPath(partId: string): string {
  const url = new URL(playbackUrl(partId));
  return `${url.pathname}${url.search}`;
}

/** `season/content` の part_id から再生ページの URL を組む。`extra` はクエリに足す。 */
export function playbackUrl(
  partId: string,
  extra: Record<string, string> = {},
): string {
  const slash = partId.indexOf("/");
  const season = slash >= 0 ? partId.slice(0, slash) : "";
  const content = slash >= 0 ? partId.slice(slash + 1) : partId;
  const url = new URL(PLAYBACK_PATH, window.location.origin);
  if (season) url.searchParams.set("season", season);
  if (content) url.searchParams.set("content", content);
  for (const [key, value] of Object.entries(extra)) {
    url.searchParams.set(key, value);
  }
  return url.href;
}

/**
 * 「作品名 - 話数名」。dアニメストアの「作品名 - 話数 - サブタイトル」に合わせる。
 * DOM から取れなければ document.title（`話数名 | 作品名 (アニメ/2022年)｜…DMM TV`）から組む。
 */
export function dmmEpisodeTitle(): string {
  const episode = firstText(TITLE_SELECTORS.episode);
  const series = firstText(TITLE_SELECTORS.series);
  if (series && episode) return `${series} - ${episode}`;
  return titleFromDocument() || series || episode;
}

function firstText(selectors: readonly string[]): string {
  for (const selector of selectors) {
    const text = document.querySelector(selector)?.textContent?.trim();
    if (text) return text;
  }
  return "";
}

function titleFromDocument(): string {
  // 全角の「｜」より後ろはサイト名。前半は「話数名 | 作品名 (アニメ/2022年)」。
  const main = document.title.split("｜")[0] ?? "";
  const [episode = "", series = ""] = main.split(" | ").map((s) => s.trim());
  if (!episode) return "";
  if (!series) return episode;
  return `${series.replace(/\s*\([^()]*\)\s*$/, "")} - ${episode}`;
}

export interface PlayerControllerDmmDeps {
  guard: ActionGuard;
  /** 今いるルームの id。別の話へ追従するときの URL に付ける。入室していなければ null。 */
  roomId: () => string | null;
  /** ホストは読み込み直すと権限を失うので、ルーターで移れないときは移らない。 */
  isHost: () => boolean;
  /** ページ自身のルーターで移る（content script は生きたまま）。ルーターが無ければ false。 */
  navigate: (path: string) => Promise<boolean>;
  /** 自動再生の制限で、ミュートで再生を始めたとき。 */
  onAutoplayMuted?: () => void;
  /** ホストがルーターで別の話へ移れなかったとき（ゲストは読み込み直して移る）。 */
  onFollowFailed?: (partId: string) => void;
}

export class PlayerControllerDmm implements PlayerController {
  // 追従で移り始めた先の話。着くまで届く操作は溜めるだけで当てない。
  private followingTarget: string | null = null;
  private followingSince = 0;
  // URL から最後に読んだ話。変わったら、追従で着いたのか自分で変えたのかを見分ける。
  private knownPartId = dmmPartId();
  private lastEpisodeChangeAt = 0;
  // 自分で話を変えた時刻。変えた本人の位置が基準になる。
  private lastLocalSwitchAt = 0;
  // 入室・追従の直後。DMM は視聴履歴の位置から再生を始めるので、その自動のイベントを送ると
  // 全員を引きずる。基準の状態を当てるまで送らず、届いた状態は溜めておく。
  private settling = false;
  private settlingSince = 0;
  private pendingState: SyncOption | null = null;
  // こちらでミュートしたか。利用者が自分で切った音は戻さない。
  private mutedForAutoplay = false;
  // 他の参加者の操作で最後に video を動かした時刻（その反響を自分の操作として扱わないため）。
  // 何も変えなかった操作（ずれの無いハートビートなど）では更新しない。settling を終えるときは、
  // 動かさなくても更新する（settleWith）。
  private lastRemoteActionAt = 0;

  constructor(private readonly deps: PlayerControllerDmmDeps) {}

  private video(): HTMLVideoElement | null {
    return findDmmVideo();
  }

  getOption(): PlayerOption {
    const v = this.video();
    return {
      time: v?.currentTime ?? 0,
      src: v?.currentSrc ?? v?.getAttribute("src") ?? null,
      paused: v?.paused ?? true,
      rate: v?.playbackRate ?? 1,
      part_id: dmmPartId(),
    };
  }

  getTitle(): string {
    return `${dmmEpisodeTitle() || document.title} | DMM TV`;
  }

  /** 直近 `windowMs` ミリ秒の間に、他の参加者の操作で video を動かしたか（settling を終えた直後も）。 */
  recentlyApplied(windowMs: number): boolean {
    return Date.now() - this.lastRemoteActionAt < windowMs;
  }

  private markApplied(): void {
    this.lastRemoteActionAt = Date.now();
  }

  /** 直近 `windowMs` ミリ秒の間に自分で話を変えたか。 */
  recentlySwitched(windowMs: number): boolean {
    return Date.now() - this.lastLocalSwitchAt < windowMs;
  }

  /**
   * 基準の状態を当てるまで自分の操作を送らない期間か。入室と追従で始まり、ホストの sync か
   * 溜めた状態を当てたら終わる（上限あり）。RoomSession はこの間ハートビートも送らない。
   */
  get isSettling(): boolean {
    return this.settling && Date.now() - this.settlingSince < SETTLE_TIMEOUT_MS;
  }

  /** 入室・追従の直後に呼ぶ（期間は isSettling）。 */
  beginSettling(): void {
    this.settling = true;
    this.settlingSince = Date.now();
    this.pendingState = null;
  }

  /** 合わせる相手がいない（ホストで溜めた状態も無い）ときに、自分の位置のまま通常に戻る。 */
  endSettling(): void {
    this.settling = false;
    this.pendingState = null;
  }

  /** loadeddata で、溜めた状態があれば当てる。false なら呼び出し側がホストへ sync を求める。 */
  applyPendingState(): boolean {
    if (!this.pendingState) return false;
    this.settleWith(this.pendingState);
    return true;
  }

  /**
   * 届いた状態に合わせて通常に戻る。何も動かさなくても反響の窓を開け、読み込み直後の DMM の
   * 自動のイベント（視聴履歴の位置への移動・自動再生）を自分の操作として送らない。
   */
  private settleWith(option: SyncOption): void {
    this.endSettling();
    this.markApplied();
    this.onSync(option);
  }

  /** DOM の見張りから呼ぶ。URL の話が変わったら、追従で着いたのか自分で変えたのかを控える。 */
  noteEpisode(): void {
    const current = dmmPartId();
    if (current === this.knownPartId) return;
    this.knownPartId = current;
    this.lastEpisodeChangeAt = Date.now();
    if (this.followingTarget === current) {
      this.followingTarget = null;
      return;
    }
    this.lastLocalSwitchAt = this.lastEpisodeChangeAt;
  }

  private videoReady(): boolean {
    const v = this.video();
    return v !== null && v.readyState >= READY_STATE_CURRENT_DATA;
  }

  onAction(operation: string, option: SyncOption): void {
    if (this.followingTarget !== null) {
      if (Date.now() - this.followingSince < FOLLOW_TIMEOUT_MS) {
        // 移る先の話の状態（話を変えた人の位置）は、着いてから当てる。
        if (option.part_id === this.followingTarget) this.pendingState = option;
        return;
      }
      // 着けなかった。次の操作でまた判断する。
      this.followingTarget = null;
    }
    // 別の話の操作なら、誰の操作でもその話へ移る（dアニメの next / prev と同じ）。
    if (this.isOtherEpisode(option)) {
      if (Date.now() - this.lastEpisodeChangeAt < EPISODE_CHANGE_GRACE_MS)
        return;
      void this.followEpisode(option);
      return;
    }
    if (this.isSettling) {
      // まだ再生できないうちは溜めて、loadeddata で当てる。再生できるなら、届いた状態
      // （送り主の位置・再生中か・速度）に合わせて通常に戻る。
      if (!this.videoReady()) {
        this.pendingState = option;
        return;
      }
      this.settleWith(option);
      return;
    }
    switch (operation) {
      case "playing":
        this.play();
        break;
      case "pause":
        this.pause();
        break;
      case "seek":
        this.seek(option);
        break;
      case "ratechange":
        this.changeRate(option);
        break;
      case "sync":
        this.onSync(option);
        break;
    }
  }

  private isOtherEpisode(option: SyncOption): boolean {
    const partId = option.part_id;
    return (
      typeof partId === "string" &&
      PART_ID_PATTERN.test(partId) &&
      partId !== dmmPartId()
    );
  }

  /**
   * ほかの参加者が別の話を再生しているので、その話へ移る。まずページ自身のルーターで移る
   * （WebSocket とホストの権限が保たれる）。使えなければ、ゲストは `party=join` 付きで読み込み
   * 直し、ホストは権限を失う（自動削除の設定ならルームが消える）ので移らずに知らせる。
   */
  private async followEpisode(option: SyncOption): Promise<void> {
    const partId = option.part_id;
    this.followingTarget = partId;
    this.followingSince = Date.now();
    // 着いた先では、溜めた状態かホストの sync を当てるまで送らない。きっかけになった操作も
    // 送り主の位置なので溜めておく。
    this.beginSettling();
    this.pendingState = option;
    if (await this.deps.navigate(playbackPath(partId))) return;
    const roomId = this.deps.roomId();
    if (this.deps.isHost() || !roomId) {
      this.followingTarget = null;
      this.endSettling();
      if (this.deps.isHost()) this.deps.onFollowFailed?.(partId);
      return;
    }
    window.location.href = playbackUrl(partId, {
      party: "join",
      room_id: roomId,
    });
  }

  onSync(option: SyncOption): void {
    const v = this.video();
    if (!v) return;
    // 小さなずれで毎回 seek すると音が飛ぶので、0.5 秒を超えたときだけ seek する。
    if (Math.abs(v.currentTime - option.time) > 0.5) {
      this.seek(option);
    }
    this.deps.guard.suppress();
    this.changeRate(option);
    this.deps.guard.suppress();
    if (option.paused === "False") {
      this.play();
    } else {
      this.pause();
    }
  }

  /**
   * こちらでミュートしていたら音を戻す。利用者の操作の中で呼ぶ。ブラウザが操作と見なさず、
   * 音を戻す代わりに再生を止めたら、ミュートに戻して再生を続け、false を返す。
   */
  restoreSound(): boolean {
    const v = this.video();
    if (!this.mutedForAutoplay || !v) {
      this.mutedForAutoplay = false;
      return true;
    }
    const wasPlaying = !v.paused;
    v.muted = false;
    if (wasPlaying && v.paused) {
      this.markApplied();
      v.muted = true;
      v.play().catch(() => undefined);
      return false;
    }
    this.mutedForAutoplay = false;
    return true;
  }

  private play(): void {
    const v = this.video();
    if (!v || !v.paused) return;
    this.deps.guard.suppress();
    this.markApplied();
    v.play().catch((error: unknown) => {
      // 未操作のページ（ロビーから来たゲスト）では音ありの再生が拒まれる。ミュートなら許される
      // ので、ミュートで始めて操作で音を戻す。ほかの失敗（MSE の状態など）は握りつぶす。
      if (!isNotAllowed(error) || v.muted) return;
      v.muted = true;
      this.mutedForAutoplay = true;
      this.deps.guard.suppress();
      this.markApplied();
      v.play().then(
        () => this.deps.onAutoplayMuted?.(),
        () => {
          v.muted = false;
          this.mutedForAutoplay = false;
        },
      );
    });
  }

  private pause(): void {
    const v = this.video();
    if (!v || v.paused) return;
    this.deps.guard.suppress();
    this.markApplied();
    v.pause();
  }

  private seek(option: SyncOption): void {
    const v = this.video();
    // 他の参加者から届いた値。有限でない値を currentTime に入れると例外になる。
    if (!v || !Number.isFinite(option.time)) return;
    this.deps.guard.suppress();
    this.markApplied();
    v.currentTime = option.time;
  }

  private changeRate(option: SyncOption): void {
    const v = this.video();
    if (!v) return;
    const rate = Number(option.rate);
    // 範囲外の値を playbackRate に入れると例外になる。
    if (!(rate > 0 && rate <= MAX_PLAYBACK_RATE)) return;
    if (v.playbackRate !== rate) {
      this.markApplied();
      v.playbackRate = rate;
    }
  }
}
