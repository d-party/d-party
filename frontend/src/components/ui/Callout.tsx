import { Info, Lightbulb, TriangleAlert, type LucideIcon } from "lucide-react";

import { cn } from "@d-party/ui";

/**
 * 注記の 3 種（色は拡張機能の演出の色）。class は `globals.css` の `.callout`。
 *
 * | kind | 用途 | 色 | アイコン |
 * | --- | --- | --- | --- |
 * | `note` | メモ（補足） | ミサイル `#7fc8f8` | i |
 * | `tip` | ヒント | パーティー `#b388ff` | 電球 |
 * | `warn` | 注意 | クラッカー `#ff9f43` | 三角の ! |
 *
 * ```tsx
 * <Callout kind="note" title="同期されないもの">
 *   <p>音量や画質、全画面表示は、それぞれの画面だけの設定です。</p>
 * </Callout>
 * ```
 *
 * 本文は `<p>` で書く（何段でもよい）。題（`title`）は省ける。アイコンを場面に合わせて替えるときは
 * `icon`（lucide-react のアイコン）。
 */
export type CalloutKind = "note" | "tip" | "warn";

const ICONS: Record<CalloutKind, LucideIcon> = {
  note: Info,
  tip: Lightbulb,
  warn: TriangleAlert,
};

export function Callout({
  kind = "note",
  title,
  icon,
  className,
  children,
}: {
  kind?: CalloutKind;
  title?: React.ReactNode;
  icon?: LucideIcon;
  className?: string;
  children?: React.ReactNode;
}): React.JSX.Element {
  const Icon = icon ?? ICONS[kind];
  return (
    <aside className={cn("callout", `callout-${kind}`, className)}>
      <Icon aria-hidden="true" strokeWidth={2} />
      {title && <p className="callout-t">{title}</p>}
      {children}
    </aside>
  );
}
