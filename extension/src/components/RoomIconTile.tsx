import { cn } from "@d-party/ui";
import { RoomIcon } from "@d-party/ui/room-icons";

const TILE =
  "flex shrink-0 items-center justify-center rounded-lg bg-amber-500/15 text-amber-700 dark:text-amber-300";

/** 常設ルームのアイコンを、琥珀色の角丸の四角に入れて出す（一覧 · 共有パネル）。飾りなので読み上げない。 */
export function RoomIconTile({
  iconKey,
  className,
  iconClassName,
}: {
  iconKey?: string | null;
  /** 四角の大きさなど。既定は `size-8`。 */
  className?: string;
  iconClassName?: string;
}): React.JSX.Element {
  return (
    <span aria-hidden className={cn(TILE, "size-8", className)}>
      <RoomIcon iconKey={iconKey} className={cn("size-4", iconClassName)} />
    </span>
  );
}

/** 作る · 変えるときの、今のアイコンを出して一覧を開け閉めするボタン。 */
export function RoomIconButton({
  iconKey,
  open,
  controls,
  onClick,
}: {
  iconKey: string;
  open: boolean;
  /** 開け閉めする一覧の id。 */
  controls: string;
  onClick: () => void;
}): React.JSX.Element {
  return (
    <button
      type="button"
      aria-label="アイコンを選ぶ"
      title="アイコンを選ぶ"
      aria-expanded={open}
      aria-controls={controls}
      onClick={onClick}
      className={cn(
        TILE,
        "size-8 transition-colors hover:bg-amber-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        open && "ring-2 ring-amber-500/70",
      )}
    >
      <RoomIcon iconKey={iconKey} className="size-4" />
    </button>
  );
}
