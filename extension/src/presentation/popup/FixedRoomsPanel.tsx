import {
  Check,
  Copy,
  Eraser,
  LoaderCircle,
  PencilLine,
  Plus,
  RefreshCw,
  RotateCcw,
  Settings,
  Trash2,
  X,
} from "lucide-react";
import { Suspense, use, useId, useState, useTransition } from "react";

import {
  FIXED_ROOM_INPUT_CLASS,
  FixedRoomFormError,
  FixedRoomIconChoices,
  FixedRoomNameRow,
  useFixedRoomCreateForm,
} from "@/components/FixedRoomCreateFields";
import {
  COPIED_TOOLTIP_CLASS,
  CopiedAnnouncement,
  CopiedLabel,
  useCopy,
} from "@/components/CopyFeedback";
import { FixedRoomSummary } from "@/components/FixedRoomSummary";
import { IconPicker } from "@/components/IconPicker";
import { RoomIconTile } from "@/components/RoomIconTile";
import { Button } from "@/components/ui/button";
import {
  FIXED_ROOM_CREATE_ERRORS,
  FIXED_ROOM_NAME_ERROR,
  FIXED_ROOM_NAME_MAX_LENGTH,
  type FixedRoomOption,
  type FixedRoomSource,
  MAX_OWNED_FIXED_ROOMS,
  cleanFixedRoomName,
} from "@/domain/fixedRooms";
import { roomUrl } from "@/infrastructure/env";
import { openOptionsSection } from "@/infrastructure/optionsPage";
import {
  clearFixedRoomBookmark,
  clearFixedRoomHistory,
  createFixedRoom,
  deleteFixedRoom,
  fetchFixedRoomOptions,
  reissueFixedRoomCode,
  updateFixedRoom,
} from "@/infrastructure/api/fixedRooms";
import { forgetFixedRoom } from "@/infrastructure/storage/fixedRoomStorage";
import {
  Switch,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
  cn,
} from "@d-party/ui";
import { Loader } from "@d-party/ui/loader";
import { DEFAULT_ROOM_ICON, ROOM_ICONS } from "@d-party/ui/room-icons";

import type { PanelLayout, TabValue } from "./tabs";

/** 常設ルームの一覧と、オーナーの操作の口（Storybook で差し替える）。操作は成功したら true。 */
export interface FixedRoomsApi extends FixedRoomSource {
  /** 名前 · アイコンのうち、変えたものだけを送る。 */
  edit: (
    code: string,
    change: { name?: string; icon?: string },
  ) => Promise<boolean>;
  setOwnerOnly: (code: string, ownerOnly: boolean) => Promise<boolean>;
  clearBookmark: (code: string) => Promise<boolean>;
  clearHistory: (code: string) => Promise<boolean>;
  /** 新しい URL（コード）にする。 */
  rotate: (code: string) => Promise<boolean>;
  remove: (code: string) => Promise<boolean>;
  /** 入ったことのある常設ルームを、この端末の一覧から外す。 */
  forget: (code: string) => Promise<boolean>;
}

const DEFAULT_API: FixedRoomsApi = {
  load: fetchFixedRoomOptions,
  create: createFixedRoom,
  edit: updateFixedRoom,
  setOwnerOnly: (code, ownerOnly) =>
    updateFixedRoom(code, { loadByOwnerOnly: ownerOnly }),
  clearBookmark: clearFixedRoomBookmark,
  clearHistory: clearFixedRoomHistory,
  rotate: reissueFixedRoomCode,
  remove: deleteFixedRoom,
  forget: forgetFixedRoom,
};

/**
 * ポップアップと設定タブの「常設ルーム」。作品を読み込むのは動画のページのサイドバー。
 *
 * - 設定タブ（`page`）: オーナーの常設ルームを作る · 管理し、入ったことのある常設ルームを一覧から外す。
 * - ポップアップ（`popup`）: 一覧（今の状態と URL のコピー）だけ。作る · 変えるは、設定タブのこの
 *   項目を開いて行う（狭いポップアップに操作を詰め込まない）。
 */
export function FixedRoomsPanel({
  api = DEFAULT_API,
  layout = "popup",
}: {
  api?: FixedRoomsApi;
  layout?: PanelLayout;
}): React.JSX.Element {
  // Promise は描画のたびに作らない（開いたとき · 操作の後に取り直すときだけ）。
  const [rooms, setRooms] = useState(() => api.load());
  // 取り直している間は、今の一覧を出したままにする（読み込み中の表示に戻さない。打ちかけの名前や
  // 開いている編集も消さない）。
  const [reloading, startReload] = useTransition();
  const reload = (): void => startReload(() => setRooms(api.load()));

  return (
    // アイコンだけのボタン（URL のコピー · 編集 · 一覧から外す）は、何をするかをツールチップで出す。
    <TooltipProvider delayDuration={300}>
      <div className="flex flex-col gap-4">
        {/* 一覧が長くてもスクロールせずに押せるよう、上に置く。 */}
        {layout === "popup" && <OpenInSettingsTab />}
        <Suspense
          fallback={
            // サイドバー · 公開サイトのロビーと同じ読み込み中の表示（文言は出さず、読み上げだけ）。ポップアップは
            // 狭いので半分（80px）にし、小さい表示向けの姿（線が太い `md`）で描く。
            <div
              className={cn(
                "flex items-center justify-center",
                layout === "popup" ? "py-8 [--dpl-art-size:80px]" : "py-10",
              )}
            >
              <Loader
                size={layout === "popup" ? "md" : "lg"}
                label="常設ルームを読み込んでいます"
              />
            </div>
          }
        >
          <div
            aria-busy={reloading}
            className={cn(
              "flex flex-col gap-4 transition-opacity",
              reloading && "opacity-60",
            )}
          >
            <Rooms
              rooms={rooms}
              api={api}
              layout={layout}
              reloading={reloading}
              onChanged={reload}
            />
          </div>
        </Suspense>
      </div>
    </TooltipProvider>
  );
}

function Rooms({
  rooms: promise,
  api,
  layout,
  reloading,
  onChanged,
}: {
  rooms: Promise<FixedRoomOption[] | null>;
  api: FixedRoomsApi;
  layout: PanelLayout;
  /** 取り直している間。重ねて取り直させない。 */
  reloading: boolean;
  onChanged: () => void;
}): React.JSX.Element {
  const rooms = use(promise);
  if (rooms === null) {
    return (
      <div className="flex flex-col items-center gap-3 py-6 text-center">
        <p className="text-xs text-muted-foreground">
          常設ルームを取得できませんでした。
        </p>
        <Button
          variant="outline"
          size="sm"
          disabled={reloading}
          onClick={onChanged}
        >
          <RefreshCw className={cn(reloading && "animate-spin")} aria-hidden />
          もう一度
        </Button>
      </div>
    );
  }
  const owned = rooms.filter((room) => room.owned);
  const visited = rooms.filter((room) => !room.owned);
  return layout === "page" ? (
    <ManagedRooms
      owned={owned}
      visited={visited}
      api={api}
      onChanged={onChanged}
    />
  ) : (
    <RoomList owned={owned} visited={visited} />
  );
}

const OWNED_TITLE = "オーナーの常設ルーム";
const VISITED_TITLE = "入ったことのある常設ルーム";

/** ポップアップ: 見るだけの一覧。 */
function RoomList({
  owned,
  visited,
}: {
  owned: FixedRoomOption[];
  visited: FixedRoomOption[];
}): React.JSX.Element {
  if (owned.length === 0 && visited.length === 0) {
    return (
      <p className="py-6 text-center text-xs text-muted-foreground">
        常設ルームはまだありません。
      </p>
    );
  }
  return (
    <>
      {owned.length > 0 && (
        <RoomGroup title={OWNED_TITLE}>
          {owned.map((room) => (
            <RoomRow key={room.code} room={room} />
          ))}
        </RoomGroup>
      )}
      {visited.length > 0 && (
        <RoomGroup title={VISITED_TITLE}>
          {visited.map((room) => (
            <RoomRow key={room.code} room={room} />
          ))}
        </RoomGroup>
      )}
    </>
  );
}

/** 見出しの付いた常設ルームの並び。`aside` は見出しの右（数など）。 */
function RoomGroup({
  title,
  aside,
  className,
  children,
}: {
  title: string;
  aside?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}): React.JSX.Element {
  const headingId = useId();
  return (
    <section
      className={cn("flex flex-col gap-2", className)}
      aria-labelledby={headingId}
    >
      <h3
        id={headingId}
        className="flex items-center justify-between text-sm font-semibold"
      >
        {title}
        {aside}
      </h3>
      {children}
    </section>
  );
}

/** 常設ルームの 1 行（今の状態と URL のコピー）。`children` はその右の操作。 */
function RoomRow({
  room,
  children,
}: {
  room: FixedRoomOption;
  children?: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className="flex items-center gap-2 rounded-lg border border-border px-3 py-2">
      <FixedRoomSummary option={room} />
      <CopyUrlButton code={room.code} />
      {children}
    </div>
  );
}

/** ポップアップから、設定タブの「常設ルーム」を開く（開いていればそのタブへ移る）。 */
function OpenInSettingsTab(): React.JSX.Element {
  const section: TabValue = "fixed";
  return (
    <Button
      variant="outline"
      size="sm"
      className="w-full"
      onClick={() =>
        // タブへフォーカスが移ればポップアップは閉じるが、念のため自分でも閉じる。
        void openOptionsSection(section).then(() => window.close())
      }
    >
      <Settings aria-hidden /> 設定タブで作成・管理
    </Button>
  );
}

/** 設定タブ: オーナーの常設ルームを作る · 管理し、入ったことのある常設ルームを一覧から外す。 */
function ManagedRooms({
  owned,
  visited,
  api,
  onChanged,
}: {
  owned: FixedRoomOption[];
  visited: FixedRoomOption[];
  api: FixedRoomsApi;
  onChanged: () => void;
}): React.JSX.Element {
  return (
    <>
      <RoomGroup
        title={OWNED_TITLE}
        aside={
          <span className="text-xs font-normal tabular-nums text-muted-foreground">
            {owned.length} / {MAX_OWNED_FIXED_ROOMS}
          </span>
        }
      >
        {owned.length === 0 && (
          <p className="text-xs text-muted-foreground">
            まだありません。作ると、オーナーとして名前や読み込める人を決められます。
          </p>
        )}
        {owned.map((room) => (
          <OwnedRoom
            key={room.code}
            room={room}
            api={api}
            onChanged={onChanged}
          />
        ))}
        <CreateForm
          create={api.create}
          full={owned.length >= MAX_OWNED_FIXED_ROOMS}
          onCreated={onChanged}
        />
      </RoomGroup>

      {visited.length > 0 && (
        <RoomGroup
          title={VISITED_TITLE}
          className="border-t border-border pt-4"
        >
          {visited.map((room) => (
            <RoomRow key={room.code} room={room}>
              <IconButton
                label="一覧から外す"
                onClick={() =>
                  void api.forget(room.code).then((ok) => ok && onChanged())
                }
              >
                <X aria-hidden />
              </IconButton>
            </RoomRow>
          ))}
        </RoomGroup>
      )}
    </>
  );
}

function OwnedRoom({
  room,
  api,
  onChanged,
}: {
  room: FixedRoomOption;
  api: FixedRoomsApi;
  onChanged: () => void;
}): React.JSX.Element {
  const switchId = useId();
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState<"rotate" | "remove" | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  /** オーナーの操作をする。できたら一覧を取り直して true。 */
  const run = async (action: () => Promise<boolean>): Promise<boolean> => {
    setBusy(true);
    setFailed(false);
    // 操作の口は失敗を値で返すが、例外でも送信中のまま残さない。
    const ok = await action().catch(() => false);
    setBusy(false);
    setConfirm(null);
    if (ok) onChanged();
    else setFailed(true);
    return ok;
  };

  return (
    <div className="flex flex-col gap-2.5 rounded-lg border border-border p-3">
      <div className="flex items-center gap-2">
        {editing ? (
          <EditForm
            room={room}
            busy={busy}
            onCancel={() => setEditing(false)}
            onSave={(change) => run(() => api.edit(room.code, change))}
          />
        ) : (
          <>
            <FixedRoomSummary option={room} />
            <CopyUrlButton code={room.code} />
            <IconButton
              label="名前とアイコンを変える"
              onClick={() => {
                // 確かめている操作は取り消す（編集中は、ほかの操作をさせない）。
                setConfirm(null);
                setEditing(true);
              }}
            >
              <PencilLine aria-hidden />
            </IconButton>
          </>
        )}
      </div>

      <label
        htmlFor={switchId}
        className="flex items-center justify-between gap-3 text-xs"
      >
        <span>
          読み込みをオーナーだけにする
          <span className="block text-[11px] text-muted-foreground">
            オフなら、URL を知っている人なら誰でも作品を差し替えられます
          </span>
        </span>
        <Switch
          id={switchId}
          checked={room.loadByOwnerOnly}
          disabled={busy}
          onCheckedChange={(checked) =>
            void run(() => api.setOwnerOnly(room.code, checked))
          }
        />
      </label>

      {confirm ? (
        <div
          role="alert"
          className="flex flex-col gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-2.5 text-xs"
        >
          <p>
            {confirm === "remove"
              ? "常設ルームを削除します。視聴履歴も消え、URL は使えなくなります。視聴中の人は退室になります。"
              : "新しい URL にします。今の URL は使えなくなり、視聴中の人は退室になります（しおりは残るので、新しい URL から続きを見られます）。"}
          </p>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="outline"
              className="flex-1"
              onClick={() => setConfirm(null)}
            >
              キャンセル
            </Button>
            <Button
              size="sm"
              variant="destructive"
              className="flex-1"
              disabled={busy}
              onClick={() =>
                void run(() =>
                  confirm === "remove"
                    ? api.remove(room.code)
                    : api.rotate(room.code),
                )
              }
            >
              {confirm === "remove" ? "削除する" : "再発行"}
            </Button>
          </div>
        </div>
      ) : (
        // 名前とアイコンを編集している間は押させない（保存の前に一覧が取り直されると、編集が閉じる）。
        <div className="flex flex-wrap gap-1.5">
          <SmallAction
            disabled={busy || editing || room.bookmark === null}
            onClick={() => void run(() => api.clearBookmark(room.code))}
            title="何も読み込まれていない状態へ戻す（履歴は残る）"
          >
            <RotateCcw aria-hidden /> しおりを外す
          </SmallAction>
          <SmallAction
            disabled={busy || editing}
            onClick={() => void run(() => api.clearHistory(room.code))}
            title="視聴履歴を消す（しおりは残る）"
          >
            <Eraser aria-hidden /> 履歴を消す
          </SmallAction>
          <SmallAction
            disabled={busy || editing}
            onClick={() => setConfirm("rotate")}
          >
            <RefreshCw aria-hidden /> URL を再発行
          </SmallAction>
          <SmallAction
            disabled={busy || editing}
            onClick={() => setConfirm("remove")}
            className="text-destructive hover:text-destructive"
          >
            <Trash2 aria-hidden /> 削除
          </SmallAction>
        </div>
      )}
      {failed && (
        <p role="alert" className="text-[11px] text-destructive">
          変更できませんでした。時間をおいてもう一度お試しください。
        </p>
      )}
    </div>
  );
}

function SmallAction({
  className,
  ...props
}: React.ComponentProps<typeof Button>): React.JSX.Element {
  return (
    <Button
      variant="ghost"
      size="sm"
      className={cn("h-7 gap-1 px-2 text-[11px] [&_svg]:size-3", className)}
      {...props}
    />
  );
}

function IconButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="size-7 shrink-0"
          aria-label={label}
          onClick={onClick}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent collisionPadding={8}>{label}</TooltipContent>
    </Tooltip>
  );
}

/**
 * URL をコピーする。コピーできたら、ボタンの上に緑の「コピーしました」を出す（マウスが離れていても
 * 出す。ボタンのアイコンもチェックに変わる）。
 */
function CopyUrlButton({ code }: { code: string }): React.JSX.Element {
  const { copied, copy } = useCopy(roomUrl(code));
  // マウスを乗せている · フォーカスしている間。押すと Radix が閉じるので、コピーできた間は別に開いておく。
  const [hovered, setHovered] = useState(false);
  return (
    <>
      <Tooltip open={copied || hovered} onOpenChange={setHovered}>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className={cn(
              "size-7 shrink-0",
              copied && "text-emerald-400 hover:text-emerald-400",
            )}
            aria-label="URL をコピー"
            onClick={copy}
          >
            {copied ? (
              <Check className="motion-safe:animate-pop-in" aria-hidden />
            ) : (
              <Copy aria-hidden />
            )}
          </Button>
        </TooltipTrigger>
        <TooltipContent
          collisionPadding={8}
          className={copied ? COPIED_TOOLTIP_CLASS : undefined}
        >
          {copied ? (
            <CopiedLabel className="motion-safe:animate-pop-in" />
          ) : (
            "URL をコピー"
          )}
        </TooltipContent>
      </Tooltip>
      <CopiedAnnouncement copied={copied} />
    </>
  );
}

/**
 * 名前とアイコンを変える。アイコンは一覧で選び、名前と一緒に「保存」で送る（書き込みの回数を抑える）。
 * 保存できたら閉じる。できなければ開いたままにする（打った名前を消さない）。
 */
function EditForm({
  room,
  busy,
  onSave,
  onCancel,
}: {
  room: FixedRoomOption;
  /** 保存している間。重ねて送らせない。 */
  busy: boolean;
  /** 変えたものだけを送る。保存できたら true。 */
  onSave: (change: { name?: string; icon?: string }) => Promise<boolean>;
  onCancel: () => void;
}): React.JSX.Element {
  const [name, setName] = useState(room.name);
  const [icon, setIcon] = useState(room.icon || DEFAULT_ROOM_ICON);
  const [error, setError] = useState(false);
  return (
    <form
      className="flex min-w-0 flex-1 flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        const cleaned = cleanFixedRoomName(name);
        if (cleaned === null) {
          setError(true);
          return;
        }
        const change = {
          ...(cleaned !== room.name ? { name: cleaned } : {}),
          ...(icon !== room.icon ? { icon } : {}),
        };
        if (Object.keys(change).length === 0) {
          onCancel();
          return;
        }
        void onSave(change).then((saved) => saved && onCancel());
      }}
    >
      <div className="flex items-center gap-1.5">
        <RoomIconTile iconKey={icon} />
        <input
          aria-label="常設ルームの名前"
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={FIXED_ROOM_NAME_MAX_LENGTH}
          autoFocus
          className={FIXED_ROOM_INPUT_CLASS}
        />
      </div>
      <IconPicker
        icons={ROOM_ICONS}
        value={icon}
        onChange={setIcon}
        label="常設ルームのアイコン"
        accent="amber"
      />
      <div className="flex justify-end gap-1.5">
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          キャンセル
        </Button>
        <Button type="submit" size="sm" disabled={busy}>
          保存
        </Button>
      </div>
      <FixedRoomFormError message={error ? FIXED_ROOM_NAME_ERROR : null} />
    </form>
  );
}

function CreateForm({
  create,
  full,
  onCreated,
}: {
  create: FixedRoomsApi["create"];
  full: boolean;
  onCreated: () => void;
}): React.JSX.Element {
  const inputId = useId();
  const iconsId = useId();
  const form = useFixedRoomCreateForm(create, onCreated);

  if (full) {
    return (
      <p className="text-[11px] text-muted-foreground">
        {FIXED_ROOM_CREATE_ERRORS.limit}
      </p>
    );
  }

  return (
    <form
      className="flex flex-col gap-1.5"
      onSubmit={(event) => void form.submit(event)}
    >
      <label htmlFor={inputId} className="sr-only">
        新しい常設ルームの名前
      </label>
      <FixedRoomNameRow
        form={form}
        inputId={inputId}
        iconsId={iconsId}
        placeholder="新しい常設ルームの名前"
      >
        <Button type="submit" size="sm" disabled={!form.canSubmit}>
          {form.busy ? (
            <LoaderCircle className="animate-spin" aria-hidden />
          ) : (
            <Plus aria-hidden />
          )}
          作成
        </Button>
      </FixedRoomNameRow>
      <FixedRoomIconChoices form={form} iconsId={iconsId} />
      <FixedRoomFormError message={form.error} />
    </form>
  );
}
