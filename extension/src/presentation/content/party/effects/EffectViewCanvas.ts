import type { EffectView, ReactionView } from "@/application/ports";
import { type EffectType, effectLabel } from "@/domain/effects";

import { EffectEngine } from "./effectEngine";

/**
 * 大拍手で下から湧き上がる拍手。リアクションの「拍手」（エクストラの `1f44f`）と同じアニメーションを、
 * リアクションの層へ流して出す。数は `MAX_ACTIVE_REACTIONS`（40）より少なくし、普通のリアクションの
 * 分を残す。
 */
const CLAP_REACTION_ID = "1f44f";
const CLAP_REACTION_COUNT = 24;
const CLAP_REACTION_SPREAD_MS = 2000;

/** 「〜 が 〜 を送りました」を出しておく時間。 */
const NOTICE_MS = 3200;

/**
 * プレイヤー（既定は `.videoWrapper`）に重ねる透明な canvas へエフェクトを描く。
 * ページへ直接差し込むので、見た目はインラインの style で持つ（ダーク前提の固定色）。
 */
export class EffectViewCanvas implements EffectView {
  private host: HTMLElement | null = null;
  private notice: HTMLElement | null = null;
  private engine: EffectEngine | null = null;
  private observer: ResizeObserver | null = null;
  private noticeTimer: number | undefined;

  /**
   * `reactions` は大拍手の拍手を流す先。`resolveContainer` はエフェクトを重ねるプレイヤー要素
   * （DMM TV は `#vodWrapper`）。
   */
  constructor(
    private readonly reactions: ReactionView,
    private readonly resolveContainer: () => HTMLElement | null = () =>
      document.querySelector<HTMLElement>(".videoWrapper"),
  ) {}

  play(effect: EffectType, opts?: { userName?: string }): void {
    this.ensureMounted();
    if (!this.host || !this.engine) return;
    this.engine.resize(this.host.clientWidth, this.host.clientHeight);
    if (!this.engine.play(effect)) return;
    if (effect === "clap") this.raiseClaps();
    if (opts?.userName) this.showNotice(opts.userName, effect);
  }

  private raiseClaps(): void {
    for (let i = 0; i < CLAP_REACTION_COUNT; i++) {
      window.setTimeout(
        () => this.reactions.play(CLAP_REACTION_ID, { mode: "normal" }),
        100 + Math.random() * CLAP_REACTION_SPREAD_MS,
      );
    }
  }

  private showNotice(userName: string, effect: EffectType): void {
    if (!this.notice) return;
    // ユーザー名は他の参加者から届く。HTML としては読ませない。
    this.notice.textContent = `${userName} が「${effectLabel(effect)}」を送りました`;
    this.notice.style.display = "block";
    window.clearTimeout(this.noticeTimer);
    this.noticeTimer = window.setTimeout(() => {
      if (this.notice) this.notice.style.display = "none";
    }, NOTICE_MS);
  }

  /**
   * 注入先ごと作り直されることがある（DMM TV は話を切り替えるとプレイヤーを描き直す）。
   * レイヤーがページから外れていたら、今のプレイヤーへ付け直す。
   */
  private ensureMounted(): void {
    if (this.host?.isConnected) return;
    const wrapper = this.resolveContainer();
    if (!wrapper) return;
    this.engine?.dispose();
    this.observer?.disconnect();
    window.clearTimeout(this.noticeTimer);
    if (getComputedStyle(wrapper).position === "static") {
      wrapper.style.position = "relative";
    }

    const host = document.createElement("div");
    Object.assign(host.style, {
      position: "absolute",
      inset: "0",
      overflow: "hidden",
      pointerEvents: "none",
      // リアクションの層（ReactionLayer）と同じ。無いと、dアニメストアでは再生中の動画の下に隠れる。
      zIndex: "5",
    });
    const canvas = document.createElement("canvas");
    canvas.setAttribute("aria-hidden", "true");
    Object.assign(canvas.style, {
      position: "absolute",
      inset: "0",
      width: "100%",
      height: "100%",
    });
    const notice = document.createElement("div");
    notice.setAttribute("role", "status");
    Object.assign(notice.style, {
      display: "none",
      position: "absolute",
      top: "24px",
      left: "50%",
      transform: "translateX(-50%)",
      maxWidth: "80%",
      boxSizing: "border-box",
      padding: "8px 16px",
      borderRadius: "999px",
      border: "1px solid rgba(255, 255, 255, 0.1)",
      background: "rgba(16, 17, 22, 0.86)",
      color: "#fafafa",
      font: '500 13px/1.4 system-ui, -apple-system, "Segoe UI", "Hiragino Sans", "Noto Sans JP", sans-serif',
      whiteSpace: "nowrap",
      overflow: "hidden",
      textOverflow: "ellipsis",
    });
    host.append(canvas, notice);
    wrapper.appendChild(host);

    const engine = new EffectEngine(
      canvas,
      window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    );
    const observer = new ResizeObserver(() => {
      engine.resize(host.clientWidth, host.clientHeight);
    });
    observer.observe(host);

    this.host = host;
    this.notice = notice;
    this.engine = engine;
    this.observer = observer;
  }
}
