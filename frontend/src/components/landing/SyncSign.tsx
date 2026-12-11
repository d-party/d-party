"use client";

import { useSyncExternalStore } from "react";

import { cn } from "@d-party/ui";

import { pauseWhenOffscreen } from "@/components/motion/offscreen";
import {
  LineIcon,
  PauseIcon,
  PersonIcon,
  PlayIcon,
  SyncPaths,
} from "@/components/ui/icons";

import styles from "./SyncSign.module.css";
import { runSyncClock } from "./syncClock";

/**
 * トップの看板「同期の連鎖」。3 台のプレイヤー（人の印は色だけ。名前は出さない）。
 *
 * 12 秒の筋書き（`SyncSign.module.css` の `bar-*` · `st-*`）: 2 台目で一時停止を押す → 2 台目が先に止まる →
 * パルスが d-party（ハブ）を通り、近い 3 台目（+0.24 秒）· 1 台目（+0.30 秒）の順に止まる → 再生も同じ順 →
 * スキップ（10 秒戻し）で 3 本のバーが一緒に飛ぶ → 3 台目が一度遅れ（時刻が薄い橙）、d-party（赤）が引き戻す。
 *
 * 動きは CSS だけ。時刻は `runSyncClock` がバーの位置から読んで書く。画面外では全部止まる
 * （無限の動き 1 つ分）。動きを減らす設定では、3 台が 12:00 でそろった絵のまま止まる。
 * 舞台の右下の小さなボタンで、利用者が止められる（WCAG 2.2.2。止めると小さな看板も一緒に止まる）。
 */

/** 看板を止めているか（舞台と小さな看板で共有する。ページを開き直すと動く）。 */
let paused = false;
const pausedListeners = new Set<() => void>();

function subscribePaused(listener: () => void): () => void {
  pausedListeners.add(listener);
  return () => pausedListeners.delete(listener);
}

function setPaused(next: boolean): void {
  paused = next;
  pausedListeners.forEach((listener) => listener());
}

function usePaused(): boolean {
  return useSyncExternalStore(
    subscribePaused,
    () => paused,
    () => false,
  );
}

/** 入れ物の ref: 画面外で CSS の動きを止め（`data-idle`）、時計を回す。 */
function attachSign(el: HTMLElement | null): (() => void) | void {
  if (!el) return;
  const stopIdle = pauseWhenOffscreen(el);
  const stopClock = runSyncClock(el);
  return () => {
    stopIdle?.();
    stopClock();
  };
}

/** 再生 / 一時停止の帯（止まると ⏸ が ▶ に替わる）。 */
function PlayPause(): React.JSX.Element {
  return (
    <span className={styles.pp}>
      <span className={styles.ppStrip}>
        <PauseIcon />
        <PlayIcon />
      </span>
    </span>
  );
}

function SkipGlyph(): React.JSX.Element {
  return (
    <LineIcon>
      <path d="m4 6 6 6-6 6" />
      <path d="m12 6 6 6-6 6" />
    </LineIcon>
  );
}

/** 操作のトースト（誰が押したかは出さない）。 */
function Toasts(): React.JSX.Element {
  return (
    <>
      <span className={cn(styles.toast, styles.toastP)}>
        <PauseIcon />
        停止
      </span>
      <span className={cn(styles.toast, styles.toastS)}>
        <SkipGlyph />
        スキップ
      </span>
    </>
  );
}

function Screen({
  n,
  color,
  delay,
}: {
  n: 1 | 2 | 3;
  color: "missile" | "party" | "cracker";
  delay: string;
}): React.JSX.Element {
  return (
    <div
      className={cn(styles.scr, styles[`scr${n}`], `c-${color}`)}
      data-sync=""
      style={{ animationDelay: delay }}
    >
      <span className={styles.who}>
        <PersonIcon />
      </span>
      <div className={styles.view}>
        <span className={styles.ov}>
          <span className={styles.ovBtn}>
            <PlayIcon />
          </span>
        </span>
        {/* 2 台目は押した画面。トーストはほかの 2 台に出る。 */}
        {n !== 2 && <Toasts />}
        {n === 3 && (
          <span className={styles.spin}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="12" cy="12" r="9" />
            </svg>
          </span>
        )}
      </div>
      <div className={styles.ctrl}>
        <PlayPause />
        <span className={styles.track}>
          <span className={styles.fill} data-src="">
            {n === 3 && <span className={styles.fix} />}
          </span>
        </span>
        <span className={styles.tc} data-tc="">
          12:00
        </span>
      </div>
    </div>
  );
}

function Pulse({
  className,
  color,
}: {
  className: string;
  color: string;
}): React.JSX.Element {
  return (
    <g className={cn(styles.pulse, className, `c-${color}`)}>
      <circle className={styles.ph} r="3.7" />
      <circle className={styles.pm} r="1.9" />
      <circle className={styles.pc} r="1" />
    </g>
  );
}

/**
 * 3 台のプレイヤーの舞台と、動きを止めるボタン。`className` は置く所（グリッドの位置 · 余白）。
 * ボタンは絵（`role="img"`。中身は読まれない）の外に置く。
 */
export function SyncStage({
  className,
}: {
  className?: string;
}): React.JSX.Element {
  const stopped = usePaused();
  return (
    <div className={cn(styles.stageWrap, className)}>
      <SignArt stopped={stopped} />
      <HoldButton
        stopped={stopped}
        className="enter-fade"
        style={{ animationDelay: "1.4s" }}
      />
    </div>
  );
}

/** 看板の動きを止める · 動かすボタン（舞台と小さな看板の両方に置く。押すとどちらも止まる）。 */
function HoldButton({
  stopped,
  className,
  style,
}: {
  stopped: boolean;
  className?: string;
  style?: React.CSSProperties;
}): React.JSX.Element {
  return (
    <button
      type="button"
      className={cn(styles.hold, className)}
      style={style}
      aria-pressed={stopped}
      aria-label="看板の動きを止める"
      title={stopped ? "看板を動かす" : "看板の動きを止める"}
      onClick={() => setPaused(!stopped)}
    >
      {stopped ? <PlayIcon /> : <PauseIcon />}
    </button>
  );
}

function SignArt({ stopped }: { stopped: boolean }): React.JSX.Element {
  return (
    <div
      ref={attachSign}
      className={styles.stageBox}
      data-paused={stopped ? "" : undefined}
      role="img"
      aria-label="3 台のプレイヤー。1 台で一時停止すると、その操作が d-party を通って、届いた順にほかの 2 台も止まる。再生とスキップも同じようにそろい、遅れた 1 台は自動で引き戻される"
    >
      <div className={styles.stage}>
        <svg
          className={cn(styles.wires, "enter-fade")}
          viewBox="0 0 100 92"
          aria-hidden="true"
          style={{ animationDelay: "0.9s" }}
        >
          <circle className={styles.hubR} cx="50" cy="49" r="6.6" />
          <line className={styles.wLine} x1="50" y1="49" x2="56" y2="41" />
          <line className={styles.wLine} x1="50" y1="49" x2="38" y2="34" />
          <line className={styles.wLine} x1="50" y1="49" x2="42" y2="57" />
          <line
            className={cn(styles.wGlow, styles.gIn, "c-party")}
            x1="56"
            y1="41"
            x2="50"
            y2="49"
          />
          <line
            className={cn(styles.wGlow, styles.gO3, "c-party")}
            x1="50"
            y1="49"
            x2="42"
            y2="57"
          />
          <line
            className={cn(styles.wGlow, styles.gO1, "c-party")}
            x1="50"
            y1="49"
            x2="38"
            y2="34"
          />
          <line
            className={cn(styles.wGlow, styles.gFix, "c-red")}
            x1="50"
            y1="49"
            x2="42"
            y2="57"
          />
          <Pulse className={styles.pIn} color="party" />
          <Pulse className={styles.pO3} color="party" />
          <Pulse className={styles.pO1} color="party" />
          <Pulse className={styles.pFix} color="red" />
          <circle
            className={cn(styles.hubF, "c-party")}
            cx="50"
            cy="49"
            r="4.2"
          />
          <circle
            className={cn(styles.hubF, styles.hubF2, "c-red")}
            cx="50"
            cy="49"
            r="4.2"
          />
          <circle className={styles.hubC} cx="50" cy="49" r="4.2" />
          <g
            className={styles.hubIco}
            transform="translate(47.3 46.3) scale(.225)"
          >
            <SyncPaths />
          </g>
        </svg>

        <Screen n={1} color="missile" delay="0.3s" />
        <Screen n={2} color="party" delay="0.42s" />
        <Screen n={3} color="cracker" delay="0.54s" />

        <span className={styles.cur}>
          <span className={styles.rip} />
          <svg viewBox="-1 -1 16 22" aria-hidden="true">
            <path d="M0 0V17L4.5 12.8 7.6 19.5 10.6 18.2 7.5 11.6 13.8 11.4Z" />
          </svg>
        </span>
      </div>
    </div>
  );
}

/**
 * 小さな看板（スマホ幅だけ。舞台が最初の画面に入らないので、3 本のバーがそろうのを見せる）。
 * 時刻は押す画面（2 本目）のもの。`className` は置く所（`.enter` など）。
 * 右端（時刻の横）に、舞台と同じ止めるボタンを置く（絵の外。最初の画面で動きを止められるように）。
 */
export function SyncMini({
  className,
  style,
}: {
  className?: string;
  style?: React.CSSProperties;
}): React.JSX.Element {
  const stopped = usePaused();
  return (
    <div className={cn(styles.miniWrap, className)} style={style}>
      <MiniArt stopped={stopped} />
      <HoldButton stopped={stopped} className={styles.miniHold} />
    </div>
  );
}

function MiniArt({ stopped }: { stopped: boolean }): React.JSX.Element {
  return (
    <div
      ref={attachSign}
      className={styles.mini}
      data-paused={stopped ? "" : undefined}
      data-sync=""
      aria-hidden="true"
    >
      <PlayPause />
      <span className={styles.lanes}>
        <span className={cn(styles.lane, "c-missile")}>
          <PersonIcon />
          <span className={styles.rail}>
            <span className={cn(styles.fill, styles.l1)} />
          </span>
        </span>
        <span className={cn(styles.lane, "c-party")}>
          <PersonIcon />
          <span className={styles.rail}>
            <span className={cn(styles.fill, styles.l2)} data-src="" />
          </span>
        </span>
        <span className={cn(styles.lane, "c-cracker")}>
          <PersonIcon />
          <span className={styles.rail}>
            <span className={cn(styles.fill, styles.l3)}>
              <span className={styles.fix} />
            </span>
          </span>
        </span>
      </span>
      <span className={styles.tc} data-tc="">
        12:00
      </span>
    </div>
  );
}
