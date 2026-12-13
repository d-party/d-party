import { AnimatePresence, motion } from "framer-motion";
import {
  History,
  LogOut,
  PanelRightClose,
  PanelRightOpen,
  Share2,
  Users,
} from "lucide-react";
import { useSyncExternalStore } from "react";

import { Announcements } from "@/components/Announcements";
import { Logo } from "@/components/Logo";
import type { Announcement } from "@/domain/announcement";
import type { FixedRoomOption, FixedRoomSource } from "@/domain/fixedRooms";
import type { RoomSettings as RoomSettingsValue } from "@/domain/roomSettings";
import type { StreamingService } from "@/domain/settings";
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

import type { SidebarState, SidebarStore, SidebarTab } from "./sidebarStore";
import { ConnectionBadge, UserCountBadge } from "./sidebar/badges";
import { FixedRoomPicker } from "./sidebar/FixedRoomPicker";
import { HistoryPanel } from "./sidebar/HistoryPanel";
import {
  ControlPanel,
  CreatePanel,
  UsersPanel,
  createDisabledReason,
} from "./sidebar/panels";
import { SharePanel } from "./sidebar/SharePanel";

export interface SidebarProps {
  store: SidebarStore;
  onCreateRoom: () => void;
  onLeave: () => void;
  onDeleteRoom: () => void;
  onUpdateRoomSettings: (settings: RoomSettingsValue) => void;
  onTabChange: (tab: SidebarTab) => void;
  /** どのサービスのプレイヤーに出しているか（既定は dアニメストア）。共有パネルの文言と、タイマーの URL を出すかが変わる。 */
  service?: StreamingService;
  /** 配信中のアナウンスの取得。省略するとアナウンスを出さない。 */
  loadAnnouncements?: () => Promise<Announcement[]>;
  /** 常設ルームの一覧の取得と作成。省略すると「常設ルームに読み込む」を出さない。 */
  fixedRooms?: FixedRoomSource;
  /** 「常設ルームに読み込む」で選んだ常設ルームへ、今の話を読み込む。 */
  onLoadFixedRoom?: (option: FixedRoomOption) => void;
}

export function Sidebar({
  store,
  onCreateRoom,
  onLeave,
  onDeleteRoom,
  onUpdateRoomSettings,
  onTabChange,
  service,
  loadAnnouncements,
  fixedRooms,
  onLoadFixedRoom,
}: SidebarProps): React.JSX.Element | null {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot);

  if (!state.visible || state.mode === "normal") return null;

  return (
    <TooltipProvider delayDuration={150}>
      <div className="relative h-full overflow-hidden">
        <AnimatePresence mode="wait" initial={false}>
          {state.collapsed ? (
            <motion.div
              key="handle"
              initial={{ x: 32, opacity: 0 }}
              animate={{ x: 0, opacity: 1 }}
              exit={{ x: 32, opacity: 0 }}
              transition={{ duration: 0.18, ease: "easeOut" }}
              className="flex h-full items-center justify-end p-2 text-foreground"
            >
              <Tooltip>
                <TooltipTrigger asChild>
                  <motion.button
                    type="button"
                    onClick={() => store.setCollapsed(false)}
                    aria-label="サイドバーを開く"
                    whileHover={{ x: -3 }}
                    whileTap={{ scale: 0.96 }}
                    transition={{ type: "spring", stiffness: 400, damping: 25 }}
                    className="group flex flex-col items-center gap-2 rounded-l-2xl bg-gradient-to-b from-neutral-900 to-black px-2.5 py-4 text-white shadow-xl ring-1 ring-white/10 backdrop-blur-sm transition-colors hover:from-neutral-800 hover:to-neutral-950"
                  >
                    <Logo className="size-4 drop-shadow" aria-hidden />
                    <PanelRightOpen
                      className="size-4 opacity-60 transition-opacity group-hover:opacity-100"
                      aria-hidden
                    />
                  </motion.button>
                </TooltipTrigger>
                <TooltipContent side="left">サイドバーを開く</TooltipContent>
              </Tooltip>
            </motion.div>
          ) : (
            <motion.div
              key="panel"
              initial={{ x: 320, opacity: 0 }}
              animate={{ x: 0, opacity: 1 }}
              exit={{ x: 320, opacity: 0 }}
              transition={{ duration: 0.22, ease: "easeOut" }}
              className="h-full"
            >
              <Panel
                state={state}
                store={store}
                onCreateRoom={onCreateRoom}
                onLeave={onLeave}
                onDeleteRoom={onDeleteRoom}
                onUpdateRoomSettings={onUpdateRoomSettings}
                onTabChange={onTabChange}
                service={service}
                loadAnnouncements={loadAnnouncements}
                fixedRooms={fixedRooms}
                onLoadFixedRoom={onLoadFixedRoom}
              />
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </TooltipProvider>
  );
}

function Panel({
  state,
  store,
  onCreateRoom,
  onLeave,
  onDeleteRoom,
  onUpdateRoomSettings,
  onTabChange,
  service = "anime-store",
  loadAnnouncements,
  fixedRooms,
  onLoadFixedRoom,
}: SidebarProps & { state: SidebarState }): React.JSX.Element {
  const isOwner = state.users.some(
    (user) => user.user_id === state.selfUserId && user.is_host === true,
  );
  const disabledReason = createDisabledReason({
    updateRequired: state.updateRequired,
    maintenance: state.connectionStatus === "maintenance",
  });
  return (
    <div className="flex h-full w-80 flex-col bg-card text-card-foreground shadow-2xl ring-1 ring-border">
      <header className="flex items-center justify-between bg-neutral-950/50 px-3 py-2.5 text-white">
        <div className="flex items-center gap-2">
          <Logo className="size-5" aria-hidden />
          <span className="text-sm font-bold tracking-tight text-[#cc0033]">
            d-party
          </span>
        </div>
        <div className="flex items-center gap-2">
          <ConnectionBadge status={state.connectionStatus} />
          <UserCountBadge count={state.users.length} />
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={() => store.setCollapsed(true)}
                aria-label="サイドバーを縮小"
                className="rounded p-1 text-white/80 hover:bg-white/10 hover:text-white"
              >
                <PanelRightClose className="size-4" aria-hidden />
              </button>
            </TooltipTrigger>
            <TooltipContent side="bottom">サイドバーを縮小</TooltipContent>
          </Tooltip>
        </div>
      </header>
      {loadAnnouncements && (
        <Announcements load={loadAnnouncements} itemClassName="px-2" />
      )}

      {state.mode === "create" &&
      !state.joined &&
      state.pickingFixedRoom &&
      fixedRooms &&
      onLoadFixedRoom ? (
        <FixedRoomPicker
          source={fixedRooms}
          onLoad={onLoadFixedRoom}
          onBack={() => store.setPickingFixedRoom(false)}
          episodeTitle={state.shareTitle}
          disabledReason={disabledReason}
          pending={state.createPending}
        />
      ) : state.mode === "create" && !state.joined ? (
        <CreatePanel
          onOpenFixedRooms={
            fixedRooms && onLoadFixedRoom
              ? () => store.setPickingFixedRoom(true)
              : undefined
          }
          onCreateRoom={onCreateRoom}
          maintenance={state.connectionStatus === "maintenance"}
          updateRequired={state.updateRequired}
          pending={state.createPending}
          draftSettings={state.draftRoomSettings}
          onChangeDraftSettings={(settings) =>
            store.setDraftRoomSettings(settings)
          }
        />
      ) : (
        <Tabs
          value={state.activeTab}
          onValueChange={(value) => {
            const tab = value as SidebarTab;
            store.setActiveTab(tab);
            onTabChange(tab);
          }}
          className="min-h-0 flex-1 gap-0 p-2"
        >
          <TabsList>
            <TabsTrigger value="share">
              <Share2 className="size-3.5" aria-hidden /> シェア
            </TabsTrigger>
            <TabsTrigger value="history">
              <History className="size-3.5" aria-hidden /> 履歴
            </TabsTrigger>
            <TabsTrigger value="users">
              <Users className="size-3.5" aria-hidden /> 参加者
            </TabsTrigger>
            <TabsTrigger value="control">
              <LogOut className="size-3.5" aria-hidden /> 操作
            </TabsTrigger>
          </TabsList>

          <div className="min-h-0 flex-1 overflow-y-auto pt-3">
            <TabsContent value="share" className="h-full">
              <SharePanel state={state} service={service} />
            </TabsContent>
            <TabsContent value="history" className="h-full">
              <HistoryPanel state={state} />
            </TabsContent>
            <TabsContent value="users">
              <UsersPanel state={state} />
            </TabsContent>
            <TabsContent value="control">
              <ControlPanel
                onLeave={onLeave}
                onDeleteRoom={onDeleteRoom}
                isOwner={isOwner}
                fixedRoom={state.fixedRoom !== null}
                roomSettings={state.roomSettings}
                onChangeRoomSettings={onUpdateRoomSettings}
              />
            </TabsContent>
          </div>
        </Tabs>
      )}
      <footer className="shrink-0 border-t border-border px-3 py-1.5 text-center text-[10px] text-muted-foreground">
        powered by <span className="font-semibold">U-Not</span>
      </footer>
    </div>
  );
}
