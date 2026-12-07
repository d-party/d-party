import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import {
  Bell,
  ChevronDown,
  ExternalLink,
  Eye,
  type LucideIcon,
  MonitorPlay,
  PictureInPicture2,
  Power,
  SlidersHorizontal,
  Smile,
  Sparkles,
  Tv,
} from "lucide-react";
import { useState } from "react";

import type { Settings } from "@/domain/settings";
import { Switch, cn } from "@d-party/ui";

import { ReactionDisplaySelect } from "./ReactionDisplaySelect";
import type { PanelLayout } from "./tabs";
import { UserProfileSection } from "./UserProfileSection";
import type { UpdateSetting } from "./useSettings";

type ToggleKey = {
  [K in keyof Settings]: Settings[K] extends boolean ? K : never;
}[keyof Settings];

interface Toggle {
  key: ToggleKey;
  label: string;
  description: string;
  icon: LucideIcon;
  /** Show the inverse, so ON means "enabled" even for keys like `hideReaction`. */
  invert?: boolean;
}

const ENABLE_TOGGLES: Toggle[] = [
  {
    key: "enableDmmTv",
    label: "DMM TV で有効にする",
    description: "DMM TV のページに d-party のボタンとサイドバーを出す",
    icon: Tv,
  },
  {
    key: "enableAnimeStore",
    label: "dアニメストアで有効にする",
    description: "dアニメストアのページに d-party のボタンとサイドバーを出す",
    icon: Tv,
  },
];

const SYNC_TOGGLES: Toggle[] = [
  {
    key: "hideReaction",
    label: "リアクションを表示",
    description: "他の人のリアクション演出を表示する",
    icon: Eye,
    invert: true,
  },
  {
    key: "hideEffect",
    label: "エフェクトを表示",
    description: "他の人のエフェクト演出（花火など）を表示する",
    icon: Sparkles,
    invert: true,
  },
  {
    key: "hideReactionIcon",
    label: "リアクションボタンを表示",
    description: "プレイヤーのリアクションボタンを表示する",
    icon: Smile,
    invert: true,
  },
  {
    // 保存値は名前と逆で、true が「通知しない」。既存ユーザーの値を保つためそのままにしている。
    key: "selfNotification",
    label: "自分の操作を通知",
    description: "自分の再生操作を通知する",
    icon: Bell,
    invert: true,
  },
];

const UTILITY_TOGGLES: Toggle[] = [
  {
    key: "autoAnotherTab",
    label: "動画は全て別タブで開く",
    description: "dアニメストアで再生を常に新しいタブで開く",
    icon: ExternalLink,
  },
  {
    key: "enablePictureInPicture",
    label: "ピクチャーインピクチャーを有効",
    description: "dアニメストアのプレイヤーに PiP ボタンを表示する",
    icon: PictureInPicture2,
  },
];

type SectionId = "enable" | "sync" | "utility";

export function SettingsPanel({
  settings,
  update,
  layout = "popup",
}: {
  settings: Settings;
  update: UpdateSetting;
  /** `page`（設定タブ）ではセクションを畳まない。 */
  layout?: PanelLayout;
}): React.JSX.Element {
  // Held here so only one section is open at a time.
  const [openSection, setOpenSection] = useState<SectionId | null>(null);
  const collapsible = layout === "popup";
  const sectionProps = (id: SectionId) =>
    collapsible
      ? {
          open: openSection === id,
          onToggle: () =>
            setOpenSection((current) => (current === id ? null : id)),
        }
      : { open: true };

  return (
    <div className="space-y-3">
      <UserProfileSection settings={settings} update={update} />

      <ToggleSection
        title="d-party の有効化"
        icon={Power}
        toggles={ENABLE_TOGGLES}
        settings={settings}
        update={update}
        {...sectionProps("enable")}
      >
        <p className="px-2 pb-1 pt-1.5 text-xs text-muted-foreground">
          オフにしたサービスでは、ボタンやサイドバーを出さず、招待リンクからも移動しません。開いているプレイヤーには、再読み込みすると反映されます。
        </p>
      </ToggleSection>

      <ToggleSection
        title="同時視聴設定"
        icon={MonitorPlay}
        toggles={SYNC_TOGGLES}
        settings={settings}
        update={update}
        {...sectionProps("sync")}
      >
        <ReactionDisplaySelect
          value={settings.reactionDisplay}
          onChange={(mode) => void update("reactionDisplay", mode)}
          layout={layout}
        />
      </ToggleSection>

      <ToggleSection
        title="ユーティリティ設定"
        badge={<AnimeStoreOnlyBadge />}
        icon={SlidersHorizontal}
        toggles={UTILITY_TOGGLES}
        settings={settings}
        update={update}
        {...sectionProps("utility")}
      />
    </div>
  );
}

function ToggleSection({
  title,
  badge,
  icon: Icon,
  toggles,
  settings,
  update,
  open,
  onToggle,
  children,
}: {
  title: string;
  /** 見出しの横に出す短い注記。 */
  badge?: React.ReactNode;
  icon: LucideIcon;
  toggles: Toggle[];
  settings: Settings;
  update: UpdateSetting;
  open: boolean;
  /** 無ければ見出しは開閉のボタンにならない（常に開いておくとき）。 */
  onToggle?: () => void;
  /** トグルの下に置くもの。 */
  children?: React.ReactNode;
}): React.JSX.Element {
  const reduce = useReducedMotion();
  return (
    <section className="rounded-xl border bg-card p-2 shadow-sm">
      {onToggle ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={onToggle}
          className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 transition-colors hover:bg-muted/70"
        >
          <Icon className="size-4 text-red-600" aria-hidden />
          <h2 className="text-sm font-semibold">{title}</h2>
          {badge}
          <ChevronDown
            className={cn(
              "ml-auto size-4 text-muted-foreground transition-transform",
              open && "rotate-180",
            )}
            aria-hidden
          />
        </button>
      ) : (
        <div className="flex items-center gap-2 px-2 py-1.5">
          <Icon className="size-4 text-red-600" aria-hidden />
          <h2 className="text-sm font-semibold">{title}</h2>
          {badge}
        </div>
      )}
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            key="content"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={
              reduce ? { duration: 0 } : { duration: 0.2, ease: "easeOut" }
            }
            className="overflow-hidden"
          >
            <div className="mt-1 space-y-0.5">
              {toggles.map((toggle) => (
                <ToggleRow
                  key={toggle.key}
                  toggle={toggle}
                  value={settings[toggle.key]}
                  onChange={(value) => void update(toggle.key, value)}
                />
              ))}
            </div>
            {children}
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
}

/**
 * dアニメストアでしか効かないセクションの印。読み上げとツールチップでは略さずに言う。
 * 文字は黒にする（白だと橙の上でコントラストが 3.6:1 しかない）。
 */
function AnimeStoreOnlyBadge(): React.JSX.Element {
  return (
    <span
      title="dアニメストア限定"
      className="rounded-full bg-anime-store px-1.5 py-px text-[10px] font-bold leading-4 text-black"
    >
      <span aria-hidden>dアニ</span>
      <span className="sr-only">dアニメストア限定</span>
    </span>
  );
}

function ToggleRow({
  toggle: { key, label, description, icon: Icon, invert },
  value,
  onChange,
}: {
  toggle: Toggle;
  /** The stored value, before `invert`. */
  value: boolean;
  onChange: (value: boolean) => void;
}): React.JSX.Element {
  return (
    <label
      htmlFor={key}
      className="flex cursor-pointer items-center justify-between gap-3 rounded-lg px-2 py-2.5 transition-colors hover:bg-muted/70"
    >
      <span className="flex items-center gap-3">
        <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <span className="flex flex-col">
          <span className="text-sm font-medium leading-tight">{label}</span>
          <span className="text-xs text-muted-foreground">{description}</span>
        </span>
      </span>
      <Switch
        id={key}
        checked={invert ? !value : value}
        onCheckedChange={(checked) => onChange(invert ? !checked : checked)}
      />
    </label>
  );
}
