"use client";

import { useCallback, useId, useState, useSyncExternalStore } from "react";

import { cn } from "../lib/utils";
import { LIQUID_COLORS, type LiquidColor } from "./artParts";
import { PourArt, PourSmall } from "./PourArt";
import { ToastArt, ToastSmall } from "./ToastArt";
import { TowerArt, TowerSmall } from "./TowerArt";

/**
 * 読み込み中の表示（パーティーのグラス）。frontend と拡張機能のサイドバーで共有する（`@d-party/ui/loader`）。
 * 見た目は `loader.css` で、使う側の CSS が `@import "@d-party/ui/loader.css";` する（ここでは読み込まない。
 * 拡張機能のサイドバーは Shadow DOM の中なので、JS から読み込んだ CSS は届かない）。表示のたびに「乾杯 · 注ぐ · シャンパンタワー」から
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
 *   （`label`）を読む。caption が変わると読み上げ直す。
 * - ボタンの中（`sm`）: ボタンには `aria-busy="true"` を付ける。ボタンの中の役割は読み上げで無視される
 *   （ボタンの中身は名前の文字としてだけ読まれる）ので、`role="status"` はボタンの外、ページに 1 つの
 *   見えない入れ物（`announce`）に置き、出た時に `label` を書く（読み込みに入ったことが読まれる）。
 *   見えない `label` はボタンの中にも残すので、ボタンの名前の頭に「読み込み中」が付く。
 * - どれを出すか · 液の色は、描いた後にクライアントで選ぶ（サーバーの HTML とずれないように）。それまでは
 *   同じ大きさの空き。
 * - 動きを減らす設定では、静止した絵がゆっくり明るさだけ変わる。画面外では止まる。
 * - `variant` · `still` は見本用（Storybook）。ふつうは渡さない。
 */
export type LoaderVariant = "toast" | "pour" | "tower";
type LoaderSize = "lg" | "md" | "sm";

const VARIANTS: readonly LoaderVariant[] = ["toast", "pour", "tower"];

/**
 * `list` から 1 つ。`avoid` を渡すとそれ以外から。
 * 見た目を選ぶだけだが、`Math.random()` は CodeQL（js/insecure-randomness）が安全でない乱数として
 * 止めるので、`crypto.getRandomValues` で引く。そのまま候補の数で割った余りをとると、2^32 が割り切れない
 * 分だけ前の候補に偏る（CodeQL の js/biased-cryptographic-random）ので、割り切れる所（`limit` 未満）に
 * 入るまで引き直す（はみ出るのは 2^32 回に候補の数より少ない回数なので、ほぼ 1 回で決まる）。
 */
function pick<T>(list: readonly T[], avoid?: T): T {
  const options = avoid === undefined ? list : list.filter((x) => x !== avoid);
  // 候補が 1 つ以下なら引かない（0 個のときに、引き直しが終わらなくならないように）。
  if (options.length <= 1) return options[0];
  const limit = 2 ** 32 - (2 ** 32 % options.length);
  for (;;) {
    const [n] = crypto.getRandomValues(new Uint32Array(1));
    if (n < limit) return options[n % options.length];
  }
}

/**
 * 画面の外にある間は入れ物に `data-idle` を付け、`loader.css` が中の動きを止める。React 19 の片付けを返す
 * ref から呼ぶ。frontend の `components/motion/offscreen.ts` の `pauseWhenOffscreen` と同じ（このパッケージは
 * frontend を読めないので、ローダーの分だけ持つ）。
 */
function pauseWhenOffscreen(el: Element): () => void {
  if (typeof IntersectionObserver === "undefined") return () => {};
  const observer = new IntersectionObserver((entries) => {
    const entry = entries.at(-1);
    if (entry) el.toggleAttribute("data-idle", !entry.isIntersecting);
  });
  observer.observe(el);
  return () => {
    observer.disconnect();
    el.removeAttribute("data-idle");
  };
}

const noSubscribe = (): (() => void) => () => {};

/** ボタンの中のローディングの読み上げ先（ページに 1 つ。`role="status"` の見えない入れ物）。 */
let announcer: HTMLElement | null = null;
/** 出ているボタンの中のローディングの数（全部消えたら入れ物を空にする）。 */
let announcing = 0;

/**
 * `text` を読み上げる（入れ物はボタンの外 · body の末尾）。入れ物を作った直後に書くと読まれないことが
 * あるので、少し待ってから書く。片付けを返す。
 */
function announce(text: string): () => void {
  if (!announcer) {
    announcer = document.createElement("div");
    announcer.setAttribute("role", "status");
    // 見えなくする。class（`sr-only`）には頼らない（拡張機能が差し込むページには、その CSS が無い）。
    announcer.style.cssText =
      "position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip-path:inset(50%);white-space:nowrap;border:0";
    document.body.append(announcer);
  }
  const region = announcer;
  announcing++;
  const timer = window.setTimeout(() => {
    region.textContent = text;
  }, 150);
  return () => {
    window.clearTimeout(timer);
    announcing--;
    if (announcing === 0) region.textContent = "";
  };
}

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
  // ボタンの中では、出た時に 1 度だけ読み上げる（描き直しのたびに読み直さないよう、関数を固定する）。
  const attach = useCallback(
    (el: HTMLSpanElement | null) => {
      if (!el) return;
      const resume = pauseWhenOffscreen(el);
      const quiet = inButton && label ? announce(label) : undefined;
      return () => {
        resume();
        quiet?.();
      };
    },
    [inButton, label],
  );
  return (
    <span
      ref={attach}
      role={inButton ? undefined : "status"}
      data-variant={shown ?? undefined}
      className={cn("dpl-root", `dpl-${size}`, still && "dpl-still", className)}
    >
      <span className="dpl-art">{art}</span>
      {caption && !inButton ? (
        <span className="dpl-caption">{caption}</span>
      ) : (
        label && <span className="sr-only">{label}</span>
      )}
    </span>
  );
}
