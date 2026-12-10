"use client";

import { Fragment } from "react";
import { ToggleRight } from "lucide-react";

import { cn } from "@d-party/ui";

import { Loader } from "@/components/loader/Loader";
import { pauseWhenOffscreen } from "@/components/motion/loop";
import { Callout } from "@/components/ui/Callout";

import styles from "./Lobby.module.css";

/**
 * ロビーの画面（ロビー `LobbyView` · 確認ページ `LegacyProbeView` で共通）。
 *
 * - `checking`: 確かめている間。土台のローディングと、その下の小さな文言。
 * - それ以外: 看板（ルーム → 拡張機能 → プレイヤー）を状態の色で描き、下に題 · 文 · 手順 · ボタン。
 *
 * ```tsx
 * <LobbyStage>
 *   <ExtensionField ref={fieldRef} />          // 拡張機能との契約の要素は、舞台の中のどこかに必ず描く
 *   <LobbyNotice state="checking" caption="ルームに接続しています" />
 * </LobbyStage>
 * ```
 *
 * 文言の板は `aria-live` なので、ローディングから切り替わったときに読み上げられる。同じ位置に
 * `LobbyNotice` を 1 つだけ置いて、props で状態を替える（板の要素を作り直さない）。
 */
export type LobbyState =
  "checking" | "supported" | "missing" | "outdated" | "disabled" | "notfound";

type SignalState = Exclude<LobbyState, "checking">;

export type LobbyNoticeProps =
  | {
      state: "checking";
      /** ローディングの下の文言。無ければ見えない「読み込み中」だけ。 */
      caption?: string;
    }
  | {
      state: SignalState;
      title: React.ReactNode;
      /** 題の下の 1 文。 */
      text?: React.ReactNode;
      /** 設定の手順など（ヒントの注記で出す）。 */
      how?: React.ReactNode;
      /** `.btn` のボタン（主は 1 つ）。 */
      actions?: React.ReactNode;
    };

/**
 * 題を文節で区切る（区切りに `<wbr>` を入れる。題は区切りと空白でだけ改行する）。
 *
 * ```tsx
 * title={phrases("ルームが", "見つかりませんでした")}
 * ```
 */
export function phrases(...parts: string[]): React.ReactNode {
  return parts.map((part, i) => (
    <Fragment key={i}>
      {i > 0 && <wbr />}
      {part}
    </Fragment>
  ));
}

/** ロビーの舞台（ページの頭から下）。 */
export function LobbyStage({
  children,
}: {
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <section className={cn("wrap", styles.lobby)} aria-label="ルームへの参加">
      {children}
    </section>
  );
}

export function LobbyNotice(props: LobbyNoticeProps): React.JSX.Element {
  return (
    <div className={styles.stage}>
      <div className={styles.visual}>
        {props.state === "checking" ? (
          <div className={styles.loading}>
            <Loader caption={props.caption} />
          </div>
        ) : (
          <LobbySignal state={props.state} />
        )}
      </div>
      <div className={styles.panels} aria-live="polite">
        {props.state !== "checking" && (
          <div key={props.state} className={styles.panel}>
            <h1 className={styles.title}>{props.title}</h1>
            {props.text && <p className={styles.text}>{props.text}</p>}
            {props.how && (
              <Callout kind="tip" icon={ToggleRight} className={styles.how}>
                <p>{props.how}</p>
              </Callout>
            )}
            {props.actions && (
              <div className={cn("btn-row", styles.actions)}>
                {props.actions}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

const ICON = {
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeLinecap: "round",
  strokeLinejoin: "round",
} as const;

const PLAY_PATH =
  "M8 5.2v13.6a.8.8 0 0 0 1.2.7l10.6-6.8a.8.8 0 0 0 0-1.4L9.2 4.5A.8.8 0 0 0 8 5.2Z";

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
function LobbySignal({ state }: { state: SignalState }): React.JSX.Element {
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
          <svg {...ICON} strokeWidth="1.9">
            <path d="M20 11a8 8 0 0 0-14.3-4.9L4 8" />
            <path d="M4 4v4h4" />
            <path d="M4 13a8 8 0 0 0 14.3 4.9L20 16" />
            <path d="M20 20v-4h-4" />
          </svg>
          {state === "notfound" && (
            <span className={cn(styles.bd, styles.bdX)}>
              <svg {...ICON} strokeWidth="3">
                <path d="M18 6 6 18" />
                <path d="m6 6 12 12" />
              </svg>
            </span>
          )}
        </span>
        <Segment className={styles.seg1} />
        <span className={cn(styles.nd, styles.ndExt)}>
          <svg {...ICON} strokeWidth="1.8">
            <path d="M19.44 7.85c-.05.32.06.65.29.88l1.57 1.57c.47.47.7 1.09.7 1.7s-.23 1.23-.7 1.7l-1.61 1.61a.98.98 0 0 1-.84.28c-.47-.07-.8-.48-.97-.93a2.5 2.5 0 1 0-3.21 3.21c.45.17.86.5.93.97a.98.98 0 0 1-.28.84l-1.61 1.61a2.4 2.4 0 0 1-1.7.7 2.4 2.4 0 0 1-1.7-.7l-1.57-1.57a1.03 1.03 0 0 0-.88-.29c-.49.07-.84.5-1.02.97a2.5 2.5 0 1 1-3.24-3.24c.46-.18.9-.53.97-1.02a1.03 1.03 0 0 0-.29-.88L2.7 13.7A2.4 2.4 0 0 1 2 12c0-.62.24-1.23.7-1.7l1.53-1.53c.24-.24.58-.35.92-.3.51.08.88.53 1.07 1.01a2.5 2.5 0 1 0 3.26-3.26c-.48-.2-.93-.56-1.01-1.07-.05-.34.06-.68.3-.92L10.3 2.7A2.4 2.4 0 0 1 12 2c.62 0 1.23.24 1.7.7l1.57 1.57c.23.23.56.34.88.29.49-.07.84-.5 1.02-.97a2.5 2.5 0 1 1 3.24 3.24c-.46.18-.9.53-.97 1.02Z" />
          </svg>
          {state === "supported" && (
            <span className={cn(styles.bd, styles.bdOk)}>
              <svg {...ICON} strokeWidth="3.2">
                <path d="m5 12.5 4.2 4.2L19 7" />
              </svg>
            </span>
          )}
          {state === "outdated" && (
            <span className={cn(styles.bd, styles.bdUp)}>
              <svg {...ICON} strokeWidth="3.2">
                <path d="M12 19V5" />
                <path d="m5 12 7-7 7 7" />
              </svg>
            </span>
          )}
          {state === "disabled" && (
            <span className={cn(styles.bd, styles.bdOff)}>
              <svg {...ICON} strokeWidth="2.8">
                <path d="M12 2v10" />
                <path d="M18.4 6.6a9 9 0 1 1-12.77.04" />
              </svg>
            </span>
          )}
        </span>
        <Segment className={styles.seg2} />
        <span className={styles.pl}>
          <span className={styles.ping} />
          <span className={styles.plView}>
            <span className={styles.plBtn}>
              <span>
                <svg viewBox="0 0 24 24" fill="currentColor">
                  <path d={PLAY_PATH} />
                </svg>
              </span>
            </span>
          </span>
          <span className={styles.plBar}>
            <svg viewBox="0 0 24 24" fill="currentColor">
              <path d={PLAY_PATH} />
            </svg>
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
