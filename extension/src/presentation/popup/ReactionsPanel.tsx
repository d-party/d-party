import { Lock, Plus, Sparkles, X } from "lucide-react";
import { useState } from "react";

import { ReactionIcon } from "@/components/reactionIcons";
import { Button } from "@/components/ui/button";
import { EFFECTS } from "@/domain/effects";
import { findExtraReaction } from "@/domain/extraReactions";
import { DEFAULT_REACTIONS } from "@/domain/reactions";

import { ReactionPicker } from "./ReactionPicker";
import type { PanelLayout } from "./tabs";

export function ReactionsPanel({
  value,
  onChange,
  layout = "popup",
}: {
  value: string[];
  onChange: (ids: string[]) => void;
  /** `page`（設定タブ）では「追加」で開かず、選ぶ一覧を常に出す。 */
  layout?: PanelLayout;
}): React.JSX.Element {
  const collapsible = layout === "popup";
  const [pickerOpen, setPickerOpen] = useState(false);

  const toggle = (id: string): void => {
    onChange(
      value.includes(id) ? value.filter((v) => v !== id) : [...value, id],
    );
  };

  const added = value.map(findExtraReaction).filter((r) => r !== undefined);

  return (
    <section className="rounded-xl border bg-card p-4 shadow-sm">
      <div className="mb-1 flex items-center gap-1.5">
        <Lock className="size-3.5 text-muted-foreground" aria-hidden />
        <h2 className="text-sm font-semibold">デフォルト</h2>
        <span className="text-xs text-muted-foreground">（変更不可）</span>
      </div>
      <div className="flex items-center gap-2 rounded-lg bg-muted/40 px-2 py-2">
        {DEFAULT_REACTIONS.map((r) => (
          <span
            key={r.id}
            title={r.label}
            className="flex size-7 items-center justify-center rounded-md text-foreground"
          >
            <ReactionIcon iconKey={r.reactIcon} className="size-4" />
          </span>
        ))}
      </div>

      <div className="mt-3 mb-1 flex items-center justify-between">
        <h2 className="text-sm font-semibold">追加したリアクション</h2>
        {collapsible && (
          <Button
            type="button"
            size="sm"
            variant={pickerOpen ? "secondary" : "outline"}
            className="h-7 gap-1 px-2 text-xs"
            aria-expanded={pickerOpen}
            onClick={() => setPickerOpen((o) => !o)}
          >
            <Plus className="size-3.5" aria-hidden />
            追加
          </Button>
        )}
      </div>

      {added.length === 0 ? (
        <p className="rounded-lg bg-muted/40 px-2 py-2 text-xs text-muted-foreground">
          {collapsible ? "「追加」から" : "下の一覧から"}
          リアクションを選ぶと、プレイヤーで使えるようになります。
        </p>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {added.map((r) => (
            <button
              key={r.id}
              type="button"
              title={`${r.label} を削除`}
              aria-label={`${r.label} を削除`}
              onClick={() => toggle(r.id)}
              className="group flex items-center gap-1 rounded-md border bg-muted/40 px-1.5 py-1 text-muted-foreground transition-colors hover:border-red-600/40 hover:text-foreground"
            >
              <ReactionIcon iconKey={r.reactIcon} className="size-4" />
              <X
                className="size-3 text-muted-foreground group-hover:text-red-600"
                aria-hidden
              />
            </button>
          ))}
        </div>
      )}

      {collapsible ? (
        pickerOpen && (
          <div className="mt-2">
            <ReactionPicker selected={value} onToggle={toggle} />
          </div>
        )
      ) : (
        <>
          <h2 className="mt-4 mb-1 text-sm font-semibold">
            リアクションを選ぶ
          </h2>
          <ReactionPicker selected={value} onToggle={toggle} />
        </>
      )}

      <div className="mt-4 border-t pt-3">
        <div className="mb-1 flex items-center gap-1.5">
          <Sparkles className="size-3.5 text-muted-foreground" aria-hidden />
          <h2 className="text-sm font-semibold">エフェクト</h2>
          <span className="text-xs text-muted-foreground">（変更不可）</span>
        </div>
        <ul className="flex flex-wrap gap-1.5">
          {EFFECTS.map((effect) => (
            <li
              key={effect.id}
              className="flex items-center gap-1.5 rounded-md border bg-muted/40 px-2 py-1 text-xs text-foreground"
            >
              {/* 色はダーク前提の固定色（プレイヤーの一覧と同じ）。 */}
              <span style={{ color: effect.color }}>
                <ReactionIcon iconKey={effect.reactIcon} className="size-4" />
              </span>
              {effect.label}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
