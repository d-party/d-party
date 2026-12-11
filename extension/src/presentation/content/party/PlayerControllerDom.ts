import type { PlayerController, PlayerSnapshot } from "@/application/ports";
import type { NavHint, PlayerOption } from "@/domain/protocol";

import { reloadToFollow } from "../dom/followReload";
import { getParam } from "../dom/utils";

const video = () => document.getElementById("video") as HTMLVideoElement | null;
const click = (selector: string): boolean => {
  const el = document.querySelector<HTMLElement>(selector);
  el?.click();
  return el !== null;
};

/** 「作品名 - 話数 - サブタイトル」。プレイヤーの戻るボタン横の表示から読む。 */
export function episodeTitle(): string {
  const text = (cls: string) =>
    document.getElementsByClassName(cls)[0]?.textContent ?? "";
  return `${text("backInfoTxt1")} - ${text("backInfoTxt2")} - ${text("backInfoTxt3")}`;
}

/** Chrome が受け付ける playbackRate の上限。 */
const MAX_PLAYBACK_RATE = 16;
/** video の readyState。これ以上なら今の位置の映像を持っている。 */
const HAVE_CURRENT_DATA = 2;

export interface PlayerControllerDomDeps {
  /** 今いるルームの id。別の話へ読み込み直して入り直すときの URL に付ける。入室前は null。 */
  roomId: () => string | null;
}

/** Drives the player by clicking its native controls. */
export class PlayerControllerDom implements PlayerController {
  private readonly deps: PlayerControllerDomDeps;
  // 届いた「次の話」などを当てるためにボタンを押している間。そのクリックを利用者の操作として
  // 送り返さない（ページのハンドラは click() の中で同期して走る）。
  private applyingHint = false;

  constructor(deps: PlayerControllerDomDeps) {
    this.deps = deps;
  }

  /** 届いた操作を当てるために、こちらがボタンを押している最中か。 */
  get isApplyingHint(): boolean {
    return this.applyingHint;
  }

  read(): PlayerSnapshot | null {
    const v = video();
    if (!v) return null;
    return {
      partId: getParam("partId") ?? "",
      time: v.currentTime,
      duration: v.duration,
      paused: v.paused,
      rate: v.playbackRate,
      ready: v.readyState >= HAVE_CURRENT_DATA,
      seeking: v.seeking,
      ended: v.ended || v.duration === v.currentTime,
    };
  }

  getOption(): PlayerOption {
    const v = video();
    return {
      time: v?.currentTime ?? 0,
      src: v?.getAttribute("src") ?? null,
      paused: v?.paused ?? true,
      rate: v?.playbackRate ?? 1,
      part_id: getParam("partId") ?? "",
    };
  }

  getTitle(): string {
    return `${episodeTitle()} | dアニメストア`;
  }

  // 再生 / 停止はプレイヤー自身のコントロール（.backArea）を通す。video を直接動かすと、
  // 中央の ▶ などプレイヤーの表示が実際の状態とずれる。
  play(): void {
    if (video()?.paused) click(".backArea");
  }

  pause(): void {
    if (video()?.paused === false) click(".backArea");
  }

  seek(time: number): void {
    const v = video();
    // 有限でない値を currentTime に入れると例外になる。
    if (!v || !Number.isFinite(time)) return;
    v.currentTime = time;
  }

  setRate(rate: number): void {
    const v = video();
    // 範囲外の値を playbackRate に入れると例外になる。
    if (!v || !(rate > 0 && rate <= MAX_PLAYBACK_RATE)) return;
    if (v.playbackRate !== rate) v.playbackRate = rate;
  }

  /** dアニメストアには、ページを読み込み直さずに任意の話へ移る手段が無い。 */
  navigate(): Promise<boolean> {
    return Promise.resolve(false);
  }

  applyHint(hint: NavHint): boolean {
    this.applyingHint = true;
    try {
      switch (hint) {
        case "next":
          return click(".nextButton");
        case "next_thumbnail":
          return clickById("nextThumbButton");
        // prev と prev_thumbnail は同じコントロールを使う。
        case "prev":
        case "prev_thumbnail":
          return this.showPrevThumbnail();
      }
    } finally {
      this.applyingHint = false;
    }
  }

  reloadTo(partId: string): boolean {
    const roomId = this.deps.roomId();
    if (!roomId) return false;
    const url = new URL(window.location.href);
    url.searchParams.set("partId", partId);
    url.searchParams.set("party", "join");
    url.searchParams.set("room_id", roomId);
    return reloadToFollow(url.href);
  }

  private showPrevThumbnail(): boolean {
    const popup = document.getElementById("prevPopupIn");
    popup?.classList.remove("hide");
    popup?.classList.add("show");
    return clickById("prevThumbButton");
  }
}

function clickById(id: string): boolean {
  const el = document.getElementById(id);
  el?.click();
  return el !== null;
}
