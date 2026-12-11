import type { PlayerController, PlayerSnapshot } from "@/application/ports";
import type { PlayerOption } from "@/domain/protocol";

import { reloadToFollow } from "../../dom/followReload";
import { getParam } from "../../dom/utils";
import { PLAYBACK_PATH } from "../paths";
import { EpisodeVideoTracker } from "./episodeVideo";

/**
 * DMM TV のプレイヤーを駆動する {@link PlayerController}。主プレイヤーは標準の video
 * （MSE の blob）なので、コントロールをクリックせず video を直接操作する。
 *
 * いつ · どこへ合わせるか（入室直後の合わせ直し · 別の話への追従 · 自分の操作の見分け）は
 * `SyncEngine` が決める。ここは video を読むことと、頼まれたとおりに動かすことだけを持つ。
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

// video がこれ以上なら、今の位置の映像を持っている（HAVE_CURRENT_DATA）。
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
  /** 今いるルームの id。別の話へ読み込み直して入り直すときの URL に付ける。入室していなければ null。 */
  roomId: () => string | null;
  /** ページ自身のルーターで移る（content script は生きたまま）。ルーターが無ければ false。 */
  navigate: (path: string) => Promise<boolean>;
  /** 自動再生の制限で、ミュートで再生を始めたとき。 */
  onAutoplayMuted?: () => void;
}

export class PlayerControllerDmm implements PlayerController {
  private readonly deps: PlayerControllerDmmDeps;
  // こちらでミュートしたか。利用者が自分で切った音は戻さない。
  private mutedForAutoplay = false;
  // 話の切り替えの途中で、前の話の video を次の話のものとして読まない。
  private readonly episodeVideo = new EpisodeVideoTracker<HTMLVideoElement>();

  constructor(deps: PlayerControllerDmmDeps) {
    this.deps = deps;
  }

  private video(): HTMLVideoElement | null {
    return findDmmVideo();
  }

  read(): PlayerSnapshot | null {
    const v = this.video();
    if (!v) return null;
    const partId = dmmPartId();
    // 前の話の映像なら、次の話の映像はまだ読み込めていない。
    const stale = this.episodeVideo.isStale(
      partId,
      v,
      v.currentSrc,
      performance.now(),
    );
    return {
      partId,
      time: v.currentTime,
      duration: v.duration,
      paused: v.paused,
      rate: v.playbackRate,
      ready: !stale && v.readyState >= READY_STATE_CURRENT_DATA,
      seeking: v.seeking,
      ended: !stale && (v.ended || v.duration === v.currentTime),
    };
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

  /**
   * ルームが別の話へ移ったので、その話へ移る。ページ自身のルーターで移る（WebSocket とホストの
   * 権限が保たれる）。ルーターが無ければ false（ゲストは `reloadTo` で読み込み直す）。
   */
  navigate(partId: string): Promise<boolean> {
    // 他の参加者から届く値なので、形を確かめてから URL に使う。
    if (!PART_ID_PATTERN.test(partId)) return Promise.resolve(false);
    return this.deps.navigate(playbackPath(partId));
  }

  /** DMM TV には「次の話」を全員で押す操作が無い（話はルーターで移る）。 */
  applyHint(): boolean {
    return false;
  }

  reloadTo(partId: string): boolean {
    const roomId = this.deps.roomId();
    if (!roomId || !PART_ID_PATTERN.test(partId)) return false;
    return reloadToFollow(
      playbackUrl(partId, { party: "join", room_id: roomId }),
    );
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
      v.muted = true;
      v.play().catch(() => undefined);
      return false;
    }
    this.mutedForAutoplay = false;
    return true;
  }

  play(): void {
    const v = this.video();
    if (!v || !v.paused) return;
    v.play().catch((error: unknown) => {
      // 未操作のページ（ロビーから来たゲスト）では音ありの再生が拒まれる。ミュートなら許される
      // ので、ミュートで始めて操作で音を戻す。ほかの失敗（MSE の状態など）は握りつぶす
      // （エンジンが間隔を空けて試し直す）。
      if (!isNotAllowed(error) || v.muted) return;
      v.muted = true;
      this.mutedForAutoplay = true;
      v.play().then(
        () => this.deps.onAutoplayMuted?.(),
        () => {
          v.muted = false;
          this.mutedForAutoplay = false;
        },
      );
    });
  }

  pause(): void {
    const v = this.video();
    if (!v || v.paused) return;
    v.pause();
  }

  seek(time: number): void {
    const v = this.video();
    // 有限でない値を currentTime に入れると例外になる。
    if (!v || !Number.isFinite(time)) return;
    v.currentTime = time;
  }

  setRate(rate: number): void {
    const v = this.video();
    // 範囲外の値を playbackRate に入れると例外になる。
    if (!v || !(rate > 0 && rate <= MAX_PLAYBACK_RATE)) return;
    if (v.playbackRate !== rate) v.playbackRate = rate;
  }
}
