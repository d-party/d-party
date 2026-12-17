import { CircleCheck } from "lucide-react";

import { cn } from "@d-party/ui";

import { useTransientFlag } from "./useTransientFlag";

/** 「コピーしました」を出しておく長さ。 */
const COPIED_FEEDBACK_MS = 1500;

/** コピーできたことを示すツールチップの見た目（`TooltipContent` の `className` に足す）。 */
export const COPIED_TOOLTIP_CLASS =
  "rounded-full bg-emerald-600 px-2.5 py-1 font-medium text-white shadow-lg shadow-emerald-950/50 motion-safe:animate-pop-in";

/**
 * `text` をクリップボードへ書き、できたら `copied` を少しの間立てる。書き込みを断られたら
 * （ページがフォーカスを失った）立てない。
 */
export function useCopy(text: string): { copied: boolean; copy: () => void } {
  const [copied, flagCopied] = useTransientFlag(COPIED_FEEDBACK_MS);
  const copy = (): void => {
    if (!text) return;
    void navigator.clipboard.writeText(text).then(flagCopied, () => undefined);
  };
  return { copied, copy };
}

/**
 * コピーできたことを示す印（緑のチェックと「コピーしました」）。色と出方は使う側が決める
 * （吹き出しは `animate-pop-in`、URL の欄は置いたままにして透明度で出し入れする）。
 */
export function CopiedLabel({
  className,
  ...props
}: React.ComponentProps<"span">): React.JSX.Element {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 whitespace-nowrap",
        className,
      )}
      {...props}
    >
      <CircleCheck className="size-3.5 shrink-0" aria-hidden />
      コピーしました
    </span>
  );
}

/**
 * 読み上げ用。コピーできたら「コピーしました」を伝える（見た目は `CopiedLabel` が出す。
 * ボタンの名前を変えても読み上げられないことがあるので、ライブリージョンで伝える）。
 */
export function CopiedAnnouncement({
  copied,
}: {
  copied: boolean;
}): React.JSX.Element {
  return (
    <span role="status" className="sr-only">
      {copied ? "コピーしました" : ""}
    </span>
  );
}
