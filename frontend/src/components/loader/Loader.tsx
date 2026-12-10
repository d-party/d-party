"use client";

import { useId, useState, useSyncExternalStore } from "react";

import { cn } from "@d-party/ui";

import { pauseWhenOffscreen } from "@/components/motion/offscreen";

import { LIQUID_COLORS, type LiquidColor } from "./artParts";
import styles from "./Loader.module.css";
import { PourArt, PourSmall } from "./PourArt";
import { ToastArt, ToastSmall } from "./ToastArt";
import { TowerArt, TowerSmall } from "./TowerArt";

/**
 * サイトの読み込み中の表示（パーティーのグラス）。表示のたびに「乾杯 · 注ぐ · シャンパンタワー」から
 * 1 つを選ぶ。注ぐ · タワーは、注ぎ直すたびにカクテルの色を 3 色から選び直す（直前と別の色。色は
 * グラスが空の時にだけ変わる）。
 *
 * ```tsx
 * <Loader caption="ルームに接続しています…" />          // 大きい表示（160px）。ロビーなど
 * <Loader size="md" caption="読み込み中" />              // カードの中（64px）
 * <button className="btn btn-pri" aria-busy="true" disabled>
 *   <Loader size="sm" />参加する                        // ボタンの中（20px · 白 1 色）
 * </button>
 * ```
 *
 * - 読み上げ: 入れ物が `role="status"`。`caption` があればそれを、無ければ見えない「読み込み中」
 *   （`label`）を読む。caption が変わると読み上げ直す。ボタンの中（`sm`）は role を付けない（ボタンに
 *   `aria-busy` を付ける）。見えない文字は残るので、ボタンの名前の頭に「読み込み中」が付く。
 * - どれを出すか · 液の色は、描いた後にクライアントで選ぶ（サーバーの HTML とずれないように）。それまでは
 *   同じ大きさの空き。
 * - 動きを減らす設定では、静止した絵がゆっくり明るさだけ変わる。画面外では止まる。
 * - `variant` · `still` は見本用（Storybook）。ふつうは渡さない。
 */
export type LoaderVariant = "toast" | "pour" | "tower";
type LoaderSize = "lg" | "md" | "sm";

const VARIANTS: readonly LoaderVariant[] = ["toast", "pour", "tower"];

/** `list` から 1 つ。`avoid` を渡すとそれ以外から。 */
function pick<T>(list: readonly T[], avoid?: T): T {
  const options = avoid === undefined ? list : list.filter((x) => x !== avoid);
  return options[Math.floor(Math.random() * options.length)];
}

const noSubscribe = (): (() => void) => () => {};

/** サーバーと hydrate の間は false、その後（とクライアントで初めて描くとき）は true。 */
function useIsClient(): boolean {
  return useSyncExternalStore(
    noSubscribe,
    () => true,
    () => false,
  );
}

type LoaderProps = {
  size?: LoaderSize;
  /** 見える説明（「ルームに接続しています…」）。`sm` では出さない。 */
  caption?: React.ReactNode;
  /** caption が無いときの読み上げ（見えない）。空文字なら何も読まない。 */
  label?: string;
  /** 出すものを決める（見本用）。無ければ表示のたびに選ぶ。 */
  variant?: LoaderVariant;
  /** 動きを減らす設定の姿で止める（見本用）。 */
  still?: boolean;
  className?: string;
};

export function Loader({
  size = "lg",
  caption,
  label = "読み込み中",
  variant,
  still = false,
  className,
}: LoaderProps): React.JSX.Element {
  const isClient = useIsClient();
  // 乱数は state の初期値で 1 度だけ引く。描くのは isClient の後だけなので、サーバーの値は使わない。
  const [picked] = useState<LoaderVariant>(() => pick(VARIANTS));
  const [color, setColor] = useState<LiquidColor>(() => pick(LIQUID_COLORS));
  const uid = `ld${useId().replace(/[^\w-]/g, "")}`;

  const shown = variant ?? (isClient ? picked : null);
  const refill = (): void =>
    setColor((current) => pick(LIQUID_COLORS, current));

  let art: React.ReactNode = null;
  if (shown && size === "sm") {
    art =
      shown === "toast" ? (
        <ToastSmall />
      ) : shown === "pour" ? (
        <PourSmall uid={uid} />
      ) : (
        <TowerSmall uid={uid} />
      );
  } else if (shown) {
    art =
      shown === "toast" ? (
        <ToastArt uid={uid} />
      ) : shown === "pour" ? (
        <PourArt uid={uid} color={color} onRefill={refill} />
      ) : (
        <TowerArt uid={uid} color={color} onRefill={refill} />
      );
  }

  const inButton = size === "sm";
  return (
    <span
      ref={pauseWhenOffscreen}
      role={inButton ? undefined : "status"}
      data-variant={shown ?? undefined}
      className={cn(
        styles.root,
        styles[size],
        still && styles.still,
        className,
      )}
    >
      <span className={styles.art}>{art}</span>
      {caption && !inButton ? (
        <span className={styles.caption}>{caption}</span>
      ) : (
        label && <span className="sr-only">{label}</span>
      )}
    </span>
  );
}
