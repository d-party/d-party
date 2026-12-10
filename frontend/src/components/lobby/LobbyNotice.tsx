"use client";

import { Fragment } from "react";
import { ToggleRight } from "lucide-react";

import { cn } from "@d-party/ui";

import { Loader } from "@/components/loader/Loader";
import { Callout } from "@/components/ui/Callout";

import styles from "./Lobby.module.css";
import { LobbySignal } from "./LobbySignal";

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
type LobbyState =
  "checking" | "supported" | "missing" | "outdated" | "disabled" | "notfound";

export type SignalState = Exclude<LobbyState, "checking">;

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

/** ルームが無い（終わった · リンクが違う）。ロビーと確認ページで同じ。 */
export const ROOM_NOT_FOUND = {
  state: "notfound",
  title: phrases("ルームが", "見つかりませんでした"),
  text: "リンクが正しいか、ルームがまだ有効かをご確認ください。",
} as const satisfies LobbyNoticeProps;

/** 拡張機能が使えないときの題（古い版 · 入っていない）。ロビーと確認ページで同じ。 */
export const EXTENSION_TITLE = {
  outdated: phrases("拡張機能が", "最新では", "ありません"),
  missing: phrases("拡張機能が", "見つかりませんでした"),
} as const;

/** 拡張機能が入っていないときの文（タイマーが無いサービス · 確認ページ）。 */
export function extensionRequiredText(serviceName: string): React.ReactNode {
  return (
    <>
      <span className="nw">{serviceName}</span> で同時視聴するには{" "}
      <span className="nw">d-party</span> 拡張機能が必要です。
    </>
  );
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
