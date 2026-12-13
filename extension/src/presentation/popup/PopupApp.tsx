import { LayoutGroup, motion, useReducedMotion } from "framer-motion";
import { type LucideIcon, Settings as SettingsIcon } from "lucide-react";
import { useId, useRef, useState } from "react";

import { Announcements } from "@/components/Announcements";
import type { Announcement } from "@/domain/announcement";
import { fetchActiveAnnouncements } from "@/infrastructure/api/announcements";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@d-party/ui";

import { BrandHeader } from "./BrandHeader";
import { type FixedRoomsApi, FixedRoomsPanel } from "./FixedRoomsPanel";
import { InfoPanel } from "./InfoPanel";
import { PersonalStatsPanel } from "./PersonalStatsPanel";
import { ReactionsPanel } from "./ReactionsPanel";
import { SettingsPanel } from "./SettingsPanel";
import { TABS } from "./tabs";
import { useSettings } from "./useSettings";

/**
 * Inactive panels stay laid out, so the popup does not jump when switching tabs.
 *
 * `visibility` is animatable and inherited: a descendant with `transition-all`
 * (Button, the stats bars) would transition the inherited `hidden` and stay
 * visible for its duration, flashing over the next panel. Turn descendant
 * transitions off while inactive so they hide at the same instant.
 */
const HIDDEN_WHEN_INACTIVE =
  "data-[state=inactive]:invisible data-[state=inactive]:pointer-events-none data-[state=inactive]:**:transition-none";

/**
 * The 実績 panel sets the popup's height; the others overlay it and scroll
 * instead of stretching the window.
 */
const REFERENCE_PANEL = HIDDEN_WHEN_INACTIVE;
const OVERLAY_PANEL = `absolute inset-0 overflow-y-auto ${HIDDEN_WHEN_INACTIVE}`;

/**
 * Chrome caps a popup at 600px and scrolls the whole document beyond that. When
 * announcements push the popup past it, the panels shrink and scroll instead, so
 * the header, the announcements, the tabs and the footer stay in view.
 */
const POPUP_MAX_HEIGHT = "max-h-[600px]";

export interface PopupAppProps {
  /** 配信中のアナウンスの取得（Storybook で差し替える）。 */
  loadAnnouncements?: () => Promise<Announcement[]>;
  /** 固定ルームの API（Storybook で差し替える）。 */
  fixedRoomsApi?: FixedRoomsApi;
}

export function PopupApp({
  loadAnnouncements = fetchActiveAnnouncements,
  fixedRoomsApi,
}: PopupAppProps): React.JSX.Element {
  const { settings, update } = useSettings();
  const [tab, setTab] = useState<string>(TABS[0].value);
  const reduce = useReducedMotion();
  const panelsRef = useRef<HTMLDivElement>(null);
  // 選んだタブの背景の layoutId をこのポップアップの中に閉じる（Storybook のように同じページに
  // 2 つ描かれても、背景が別のポップアップのタブへ飛ばない）。
  const tabsLayoutGroup = useId();

  const changeTab = (value: string): void => {
    // 実績で下へスクロールしたまま切り替えると、重ねるパネルがその分ずれるので戻す。
    panelsRef.current?.scrollTo({ top: 0 });
    setTab(value);
  };

  return (
    <motion.div
      initial={reduce ? false : { opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2, ease: "easeOut" }}
      className={`flex min-h-[480px] ${POPUP_MAX_HEIGHT} flex-col bg-background text-foreground`}
    >
      <BrandHeader className="px-5 py-4">
        <OpenSettingsTabLink />
      </BrandHeader>

      <Announcements load={loadAnnouncements} itemClassName="px-4" />

      <Tabs value={tab} onValueChange={changeTab} className="min-h-0 gap-0">
        <TabsList className="mx-4 mt-3 h-auto w-auto shrink-0">
          <LayoutGroup id={tabsLayoutGroup}>
            {TABS.map(({ value, label, icon }) => (
              <LabeledTab
                key={value}
                value={value}
                label={label}
                icon={icon}
                active={tab === value}
              />
            ))}
          </LayoutGroup>
        </TabsList>

        {/* The 実績 panel is in the flow, so it scrolls with this box; the
            overlays fill the box and scroll on their own. */}
        <div
          ref={panelsRef}
          className={`relative min-h-0 ${tab === "stats" ? "overflow-y-auto" : "overflow-hidden"}`}
        >
          <TabsContent value="settings" forceMount className={OVERLAY_PANEL}>
            <main className="p-4">
              <SettingsPanel settings={settings} update={update} />
            </main>
          </TabsContent>

          {/* 開いたときに取りに行く（forceMount しない。ポップアップを開くたびに API を叩かない）。 */}
          <TabsContent value="fixed" className={OVERLAY_PANEL}>
            <main className="p-4">
              <FixedRoomsPanel api={fixedRoomsApi} />
            </main>
          </TabsContent>

          <TabsContent value="reaction" forceMount className={OVERLAY_PANEL}>
            <main className="p-4">
              <ReactionsPanel
                value={settings.extraReactions}
                onChange={(ids) => void update("extraReactions", ids)}
              />
            </main>
          </TabsContent>

          <TabsContent value="stats" forceMount className={REFERENCE_PANEL}>
            <main className="p-4">
              <PersonalStatsPanel />
            </main>
          </TabsContent>

          <TabsContent value="info" forceMount className={OVERLAY_PANEL}>
            <main className="p-4">
              <InfoPanel />
            </main>
          </TabsContent>
        </div>
      </Tabs>

      {/* タブを縦並び（アイコンと名前）にして高くなった 8px を、ここの余白で返す（ポップアップの高さを保つ）。 */}
      <footer className="mt-auto shrink-0 px-4 py-2 text-center text-[11px] text-muted-foreground">
        v{chrome.runtime.getManifest().version} · powered by U-Not
      </footer>
    </motion.div>
  );
}

const OPEN_SETTINGS_TAB_LABEL = "設定を別タブで開く";

/**
 * 設定タブ（options.html）を開く歯車のボタン。開いていればそのタブへ移る。ポップアップは
 * 狭いので、同じ設定を広い画面で触れるようにする。アイコンだけなので、何をするかは
 * ツールチップと読み上げで伝える。
 */
function OpenSettingsTabLink(): React.JSX.Element {
  const open = (): void => {
    // タブへフォーカスが移ればポップアップは閉じるが、念のため自分でも閉じる。
    void chrome.runtime.openOptionsPage().finally(() => window.close());
  };
  return (
    <TooltipProvider delayDuration={300}>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            onClick={open}
            aria-label={OPEN_SETTINGS_TAB_LABEL}
            className="flex size-8 items-center justify-center rounded-md text-white/70 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40"
          >
            <SettingsIcon className="size-5" aria-hidden />
          </button>
        </TooltipTrigger>
        {/* 右端のボタンなので、ポップアップの縁に張り付かないよう少し離す。 */}
        <TooltipContent collisionPadding={8}>
          {OPEN_SETTINGS_TAB_LABEL}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/**
 * アイコンの下に名前を出すタブ。名前はいつも出す（アイコンだけでは、マウスを乗せるまで何のタブか
 * 分からない）。5 つで幅を等分するので、選び直しても位置が動かない。選んでいるタブは浮き上がった
 * 背景で示し、背景は選んだタブへ滑らせる。
 *
 * 名前は 10px（5 つで 1 つ 64px。いちばん長い「リアクション」が 60px）。Chrome の最小フォント
 * サイズで大きくなっても、長い名前のタブが広がるだけで全部読める。最大（24px）でも 5 つが並びの
 * 内側（320px）に余裕を持って収まるよう、名前は 84px までにして（84 × 2 + 48 × 3 = 312）、
 * はみ出す分は省略する。切るのは横だけにする（縦も切ると、
 * 行の高さを詰めた文字の上下が欠ける）。
 */
function LabeledTab({
  value,
  label,
  icon: Icon,
  active,
}: {
  value: string;
  label: string;
  icon: LucideIcon;
  active: boolean;
}): React.JSX.Element {
  const reduce = useReducedMotion();
  // 選んだタブの背景はタブの重なりの一番下（isolate の中の -z-10）に置き、アイコン・名前・フォーカスの
  // 枠をその上に描く。枠は内側に outline で描く（外に出すと隣の名前に重なり、内側の box-shadow は
  // 背景に隠れる。矢印キーで移ると選択も移るので、フォーカスのあるタブはいつも背景付き）。
  return (
    <TabsTrigger
      value={value}
      className="relative isolate flex-col gap-0.5 px-0 py-1 text-[10px] leading-none hover:text-foreground focus-visible:-outline-offset-2 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring focus-visible:ring-0 focus-visible:ring-offset-0 data-[state=active]:bg-transparent data-[state=active]:shadow-none"
    >
      {active && (
        <motion.span
          layoutId="popup-tab-active"
          aria-hidden
          className="absolute inset-0 -z-10 bg-card shadow-sm"
          // 角丸は style で渡す（framer-motion が、幅の違うタブへ滑る間の伸び縮みを補正する。
          // class の角丸は補正されずにゆがむ）。8px は rounded-md と同じ。
          style={{ borderRadius: 8 }}
          transition={
            reduce ? { duration: 0 } : { duration: 0.2, ease: "easeOut" }
          }
        />
      )}
      <Icon className="size-4 shrink-0" aria-hidden />
      <span className="max-w-[84px] overflow-x-clip text-ellipsis whitespace-nowrap">
        {label}
      </span>
    </TabsTrigger>
  );
}
