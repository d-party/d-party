"use client";

import { cn } from "@d-party/ui";

import { pauseWhenOffscreen } from "@/components/motion/offscreen";

import styles from "./BgGlow.module.css";

/**
 * 背景の光（水色 · すみれ · 赤のぼかし 3 枚がゆっくり漂う）。全ページの頭に敷く。
 *
 * ```tsx
 * export default function Page() {
 *   return (
 *     <>
 *       <BgGlow />
 *       <PageHead … />
 *       …
 *     </>
 *   );
 * }
 * ```
 *
 * - ページの一番外（`<main>` の直下）に置く。ページの上端（ヘッダーの裏）から 960px を `<body>` に
 *   対して敷き、本文の後ろ（`z-index: -1`）に描く。`position` や `transform` を持つ要素の中に
 *   置くと、その要素が基準になる。
 * - 高さを変えるときは `className`（Tailwind。例: トップは `h-[1400px]`、短いページは
 *   `bottom-0 h-auto max-h-[960px]`）。
 * - 画面外では止まる（無限の動き 1 つ分）。動きを減らす設定では止まる。
 */
export function BgGlow({
  className,
}: {
  className?: string;
}): React.JSX.Element {
  return (
    <div
      ref={pauseWhenOffscreen}
      className={cn(
        "pointer-events-none absolute inset-x-0 top-0 -z-10 h-[960px] overflow-hidden",
        className,
      )}
      aria-hidden="true"
    >
      <div className={cn(styles.blob, styles.c)} />
      <div className={cn(styles.blob, styles.a)} />
      <div className={cn(styles.blob, styles.b)} />
    </div>
  );
}
