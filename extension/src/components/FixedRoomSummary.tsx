import { Lock } from "lucide-react";

import { RoomIconTile } from "@/components/RoomIconTile";
import {
  type FixedRoomOption,
  canLoad,
  describeFixedRoom,
} from "@/domain/fixedRooms";
import { cn } from "@d-party/ui";

/**
 * 常設ルームの 1 行分の中身（アイコン · 名前 · 今の状態）。ポップアップと設定タブの一覧、サイドバーの
 * 読み込み先の選択で使う。ボタンの中にも置くので、`span` だけで組む。
 *
 * `forLoading`（読み込み先として出す）では、自分がオーナーのものに「オーナー」を付け、読み込めない
 * 常設ルーム（オーナーだけが読み込める）はそのことを状態の代わりに出す。そうでなければ、読み込みを
 * オーナーに限っている常設ルームに鍵の印を付ける。
 */
export function FixedRoomSummary({
  option,
  forLoading = false,
}: {
  option: FixedRoomOption;
  forLoading?: boolean;
}): React.JSX.Element {
  const { text, watching } = describeFixedRoom(option);
  const refused = forLoading && !canLoad(option);
  const locked = forLoading ? refused : option.loadByOwnerOnly;
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2.5">
      <RoomIconTile iconKey={option.icon} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span
          className={cn(
            "flex min-w-0 items-center gap-1.5 font-semibold",
            forLoading ? "text-[13px]" : "text-sm",
          )}
        >
          <span className="truncate">{option.name}</span>
          {forLoading && option.owned && (
            <span className="shrink-0 rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium leading-none text-amber-700 dark:text-amber-300">
              オーナー
            </span>
          )}
          {locked && (
            <Lock
              className="size-3 shrink-0 text-muted-foreground"
              // 読み込み先では、下の状態の文が同じことを言う。
              {...(refused
                ? { "aria-hidden": true }
                : { "aria-label": "オーナーだけが読み込める" })}
            />
          )}
        </span>
        <span className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
          <span
            aria-hidden
            className={cn(
              "size-1.5 shrink-0 rounded-full",
              watching && !refused
                ? "bg-emerald-500"
                : "bg-muted-foreground/60",
            )}
          />
          <span className="truncate">
            {refused ? "オーナーだけが読み込めます" : text}
          </span>
        </span>
      </span>
    </span>
  );
}
