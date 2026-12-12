import {
  Clock,
  DoorOpen,
  type LucideIcon,
  RotateCcw,
  Smile,
  Sparkles,
  WandSparkles,
} from "lucide-react";
import { useState } from "react";

import { ReactionIcon } from "@/components/reactionIcons";
import { Button } from "@/components/ui/button";
import { EFFECTS } from "@/domain/effects";
import { totalEffects, totalReactions } from "@/domain/personalStats";
import { REACTION_META, REACTION_TYPES } from "@/domain/reactions";
import { cn } from "@d-party/ui";

import type { PanelLayout } from "./tabs";
import { usePersonalStats } from "./usePersonalStats";

/** "1分未満" / "X分" under an hour, then whole hours ("X時間"); never days. */
function formatDuration(ms: number): string {
  const totalMinutes = Math.floor(ms / 60000);
  if (totalMinutes < 1) return "1分未満";
  const hours = Math.floor(totalMinutes / 60);
  if (hours === 0) return `${totalMinutes}分`;
  return `${hours}時間`;
}

function formatSince(since: number | null): string | null {
  if (since === null) return null;
  const d = new Date(since);
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}

function StatCard({
  icon: Icon,
  label,
  value,
  className,
}: {
  icon: LucideIcon;
  label: string;
  value: string;
  className?: string;
}): React.JSX.Element {
  return (
    <div className={cn("rounded-xl border bg-card p-3 shadow-sm", className)}>
      <div className="flex items-center gap-1.5 text-muted-foreground">
        <Icon className="size-3.5" aria-hidden />
        <p className="text-xs">{label}</p>
      </div>
      <p className="mt-1.5 text-2xl font-bold tabular-nums leading-none">
        {value}
      </p>
    </div>
  );
}

interface BreakdownItem {
  id: string;
  label: string;
  icon: React.ReactNode;
  count: number;
  /** アイコンだけでは分かりにくいものは、名前も並べて出す。 */
  showLabel?: boolean;
}

/** 種類ごとの回数を、いちばん多いものを満たした棒で並べる。 */
function Breakdown({
  title,
  emptyText,
  items,
}: {
  title: string;
  emptyText: string;
  items: BreakdownItem[];
}): React.JSX.Element {
  const max = Math.max(1, ...items.map((item) => item.count));
  const total = items.reduce((sum, item) => sum + item.count, 0);
  return (
    <section className="rounded-xl border bg-card p-4 shadow-sm">
      <h2 className="mb-3 text-sm font-semibold">{title}</h2>
      {total === 0 ? (
        <p className="text-xs text-muted-foreground">{emptyText}</p>
      ) : (
        <ul className="space-y-2">
          {items.map((item) => (
            <li key={item.id} className="flex items-center gap-2">
              <span
                className="flex h-5 shrink-0 items-center gap-1.5 text-sm"
                aria-label={item.showLabel ? undefined : item.label}
                title={item.label}
              >
                {item.icon}
                {item.showLabel && (
                  <span className="w-16 truncate text-xs">{item.label}</span>
                )}
              </span>
              <span className="h-2 flex-1 overflow-hidden rounded-full bg-muted">
                <span
                  className="block h-full rounded-full bg-red-600 transition-all"
                  style={{ width: `${(item.count / max) * 100}%` }}
                />
              </span>
              <span className="w-8 shrink-0 text-right text-xs tabular-nums">
                {item.count.toLocaleString()}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function PersonalStatsPanel({
  layout = "popup",
}: {
  /**
   * エフェクトの数（合計と内訳）は、横幅のある設定タブ（`page`）にだけ出す。ポップアップでは
   * 縦に長くなりすぎるので出さない（数えるのはどちらでも続ける）。
   */
  layout?: PanelLayout;
}): React.JSX.Element {
  const showEffects = layout === "page";
  const { stats, reset } = usePersonalStats();
  const [confirming, setConfirming] = useState(false);

  const since = formatSince(stats.since);
  const reactionItems: BreakdownItem[] = REACTION_TYPES.map((type) => ({
    id: type,
    label: REACTION_META[type].label,
    icon: REACTION_META[type].emoji,
    count: stats.reactionsByType[type],
  }));
  const effectItems: BreakdownItem[] = EFFECTS.map((effect) => ({
    id: effect.id,
    label: effect.label,
    icon: (
      // 色はダーク前提の固定色（プレイヤーの一覧・リアクションのタブと同じ）。
      <span style={{ color: effect.color }}>
        <ReactionIcon iconKey={effect.reactIcon} className="size-3.5" />
      </span>
    ),
    count: stats.effectsByType[effect.id],
    showLabel: true,
  }));

  const doReset = async (): Promise<void> => {
    await reset();
    setConfirming(false);
  };

  return (
    <div className="space-y-3">
      {/*
        ポップアップ（2 列）: ルーム 2 枚 / リアクションと接続時間。
        設定タブ（2 列）: ルーム 2 枚 / 送った数 2 枚 / 接続時間（横いっぱい）。
        設定タブ（広いとき · 6 列）: ルーム 2 枚と接続時間 / 送った数 2 枚。送った数を order で後ろへ回す。
      */}
      <div className="grid grid-cols-2 gap-2 @lg:grid-cols-6 @lg:gap-3">
        <StatCard
          icon={Sparkles}
          label="作成したルーム"
          value={stats.roomsCreated.toLocaleString()}
          className="@lg:col-span-2"
        />
        <StatCard
          icon={DoorOpen}
          label="参加したルーム"
          value={stats.roomsJoined.toLocaleString()}
          className="@lg:col-span-2"
        />
        <StatCard
          icon={Smile}
          label="送ったリアクション"
          value={totalReactions(stats).toLocaleString()}
          className="@lg:order-1 @lg:col-span-3"
        />
        {showEffects && (
          <StatCard
            icon={WandSparkles}
            label="送ったエフェクト"
            value={totalEffects(stats).toLocaleString()}
            className="@lg:order-1 @lg:col-span-3"
          />
        )}
        <StatCard
          icon={Clock}
          label="接続時間"
          value={formatDuration(stats.connectionMs)}
          className={showEffects ? "col-span-2 @lg:col-span-2" : undefined}
        />
      </div>

      <div className="space-y-3 @lg:grid @lg:grid-cols-2 @lg:gap-3 @lg:space-y-0">
        <Breakdown
          title="リアクション内訳"
          emptyText="まだリアクションを送っていません。"
          items={reactionItems}
        />
        {showEffects && (
          <Breakdown
            title="エフェクト内訳"
            emptyText="まだエフェクトを送っていません。"
            items={effectItems}
          />
        )}
      </div>

      <div className="flex items-center justify-between gap-2 px-1">
        <p className="text-[11px] text-muted-foreground">
          {since ? `${since} から計測` : "ブラウザに保存されます"}
        </p>
        {confirming ? (
          <span className="flex items-center gap-1">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-xs text-muted-foreground"
              onClick={() => setConfirming(false)}
            >
              キャンセル
            </Button>
            <Button
              type="button"
              size="sm"
              className="h-7 bg-red-600 px-2 text-xs text-white hover:bg-red-700"
              onClick={() => void doReset()}
            >
              リセットする
            </Button>
          </span>
        ) : (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
            onClick={() => setConfirming(true)}
          >
            <RotateCcw className="size-3.5" aria-hidden />
            リセット
          </Button>
        )}
      </div>
    </div>
  );
}
