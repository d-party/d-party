"use client";

import { pauseWhenOffscreen } from "@/components/motion/loop";

/**
 * ループする CSS の動きを持つ飾りの入れ物（画面外では止まる。`components/motion/loop.ts`）。
 * サーバーコンポーネントから ref を渡せないので、この client の部品で包む。飾りなので `aria-hidden`。
 */
export function Loop({
  className,
  children,
}: {
  className?: string;
  children?: React.ReactNode;
}): React.JSX.Element {
  return (
    <div ref={pauseWhenOffscreen} className={className} aria-hidden="true">
      {children}
    </div>
  );
}
