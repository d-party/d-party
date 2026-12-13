"use client";

import { cn } from "@d-party/ui";

import { pauseWhenOffscreen } from "@/components/motion/offscreen";
import { CheckIcon, LineIcon, PlayIcon, SyncIcon } from "@/components/ui/icons";

import styles from "./Lobby.module.css";
import type { SignalState } from "./LobbyNotice";

function Segment({ className }: { className: string }): React.JSX.Element {
  return (
    <span className={cn(styles.seg, className)}>
      <span className={styles.segDash} />
      <span className={styles.segFill} />
      <span className={styles.pz} />
    </span>
  );
}

/**
 * 看板: ルーム → 拡張機能 → プレイヤー の 3 つの点を、再生バーのような 1 本の線でつなぐ。
 * 入っている = プレイヤーまで赤く進む · 入っていない = 破線（パルスが途中で消える）· 古い版 = 拡張機能が
 * 注意の色 · 無効 = 電源の札 · ルームが無い = ルームの点が破線。飾りなので読み上げない。
 */
export function LobbySignal({
  state,
}: {
  state: SignalState;
}): React.JSX.Element {
  return (
    <div
      ref={pauseWhenOffscreen}
      className={styles.sig}
      data-state={state}
      aria-hidden="true"
    >
      <div className={styles.row}>
        <span className={cn(styles.nd, styles.ndRoom)}>
          <span className={styles.ping} />
          <SyncIcon strokeWidth={1.9} />
          {state === "notfound" && (
            <span className={cn(styles.bd, styles.bdX)}>
              <LineIcon strokeWidth={3}>
                <path d="M18 6 6 18" />
                <path d="m6 6 12 12" />
              </LineIcon>
            </span>
          )}
        </span>
        <Segment className={styles.seg1} />
        <span className={cn(styles.nd, styles.ndExt)}>
          <LineIcon strokeWidth={1.8}>
            <path d="M19.44 7.85c-.05.32.06.65.29.88l1.57 1.57c.47.47.7 1.09.7 1.7s-.23 1.23-.7 1.7l-1.61 1.61a.98.98 0 0 1-.84.28c-.47-.07-.8-.48-.97-.93a2.5 2.5 0 1 0-3.21 3.21c.45.17.86.5.93.97a.98.98 0 0 1-.28.84l-1.61 1.61a2.4 2.4 0 0 1-1.7.7 2.4 2.4 0 0 1-1.7-.7l-1.57-1.57a1.03 1.03 0 0 0-.88-.29c-.49.07-.84.5-1.02.97a2.5 2.5 0 1 1-3.24-3.24c.46-.18.9-.53.97-1.02a1.03 1.03 0 0 0-.29-.88L2.7 13.7A2.4 2.4 0 0 1 2 12c0-.62.24-1.23.7-1.7l1.53-1.53c.24-.24.58-.35.92-.3.51.08.88.53 1.07 1.01a2.5 2.5 0 1 0 3.26-3.26c-.48-.2-.93-.56-1.01-1.07-.05-.34.06-.68.3-.92L10.3 2.7A2.4 2.4 0 0 1 12 2c.62 0 1.23.24 1.7.7l1.57 1.57c.23.23.56.34.88.29.49-.07.84-.5 1.02-.97a2.5 2.5 0 1 1 3.24 3.24c-.46.18-.9.53-.97 1.02Z" />
          </LineIcon>
          {state === "supported" && (
            <span className={cn(styles.bd, styles.bdOk)}>
              <CheckIcon strokeWidth={3.2} />
            </span>
          )}
          {state === "outdated" && (
            <span className={cn(styles.bd, styles.bdUp)}>
              <LineIcon strokeWidth={3.2}>
                <path d="M12 19V5" />
                <path d="m5 12 7-7 7 7" />
              </LineIcon>
            </span>
          )}
          {state === "disabled" && (
            <span className={cn(styles.bd, styles.bdOff)}>
              <LineIcon strokeWidth={2.8}>
                <path d="M12 2v10" />
                <path d="M18.4 6.6a9 9 0 1 1-12.77.04" />
              </LineIcon>
            </span>
          )}
        </span>
        <Segment className={styles.seg2} />
        <span className={styles.pl}>
          <span className={styles.ping} />
          <span className={styles.plView}>
            <span className={styles.plBtn}>
              <span>
                <PlayIcon />
              </span>
            </span>
          </span>
          <span className={styles.plBar}>
            <PlayIcon />
            <span className={styles.plTrack}>
              <span className={styles.plFill} />
            </span>
          </span>
        </span>
      </div>
      <div className={styles.lbl}>
        <span className={styles.lbRoom}>ルーム</span>
        <span className={styles.lbExt}>拡張機能</span>
        <span className={styles.lbPlay}>プレイヤー</span>
      </div>
    </div>
  );
}
