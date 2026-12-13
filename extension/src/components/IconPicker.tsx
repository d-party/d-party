import { Check } from "lucide-react";
import type { IconType } from "react-icons";

import { cn } from "@d-party/ui";

const ACCENTS = {
  // ユーザーのアイコン（ポップアップ · 設定タブのアクセント）。
  red: { selected: "bg-red-600 text-white", check: "text-red-600" },
  // 常設ルームのアイコン（常設ルームの部品のアクセント）。
  amber: {
    selected: "bg-amber-500 text-black",
    check: "text-amber-600",
  },
} as const;

/**
 * 絵の一覧から 1 つ選ぶ（ユーザーのアイコン · 常設ルームのアイコン）。`icons` は表示する順の表で、
 * 描くのは表を引いた部品（描画のたびに部品を作らない）。
 */
export function IconPicker({
  icons,
  value,
  onChange,
  label,
  accent = "red",
  className,
}: {
  icons: Record<string, IconType>;
  value: string;
  onChange: (key: string) => void;
  /** 一覧の名前（読み上げ）。 */
  label: string;
  accent?: keyof typeof ACCENTS;
  className?: string;
}): React.JSX.Element {
  const colors = ACCENTS[accent];
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={cn(
        "grid max-h-44 grid-cols-8 gap-1 overflow-y-auto rounded-lg border bg-muted/30 p-2 @lg:max-h-none @lg:grid-cols-[repeat(auto-fill,minmax(2.5rem,1fr))]",
        className,
      )}
    >
      {Object.entries(icons).map(([key, Icon]) => {
        const selected = key === value;
        return (
          <button
            key={key}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={key}
            title={key}
            onClick={() => onChange(key)}
            className={cn(
              "relative flex aspect-square items-center justify-center rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              selected
                ? colors.selected
                : "text-muted-foreground hover:bg-muted hover:text-foreground",
            )}
          >
            <Icon className="size-4 @lg:size-5" aria-hidden />
            {selected && (
              <Check
                className={cn(
                  "absolute -right-0.5 -top-0.5 size-3 rounded-full bg-white",
                  colors.check,
                )}
                aria-hidden
              />
            )}
          </button>
        );
      })}
    </div>
  );
}
