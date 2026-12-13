import {
  Check,
  Copy,
  Eraser,
  KeyRound,
  LoaderCircle,
  Lock,
  PencilLine,
  Plus,
  RefreshCw,
  RotateCcw,
  Settings,
  Sofa,
  Trash2,
  X,
} from "lucide-react";
import { Suspense, use, useId, useState } from "react";

import { IconPicker } from "@/components/IconPicker";
import { RoomIconButton, RoomIconTile } from "@/components/RoomIconTile";
import { Button } from "@/components/ui/button";
import { useTransientFlag } from "@/components/useTransientFlag";
import {
  type CreateFixedRoomResult,
  FIXED_ROOM_NAME_MAX_LENGTH,
  type FixedRoomOption,
  MAX_OWNED_FIXED_ROOMS,
  cleanFixedRoomName,
} from "@/domain/fixedRooms";
import { roomUrl } from "@/infrastructure/env";
import { openOptionsSection } from "@/infrastructure/optionsPage";
import {
  clearFixedRoomHistory,
  createFixedRoom,
  deleteFixedRoom,
  fetchFixedRoomOptions,
  rotateFixedRoom,
  updateFixedRoom,
} from "@/infrastructure/api/fixedRooms";
import { forgetFixedRoom } from "@/infrastructure/storage/fixedRoomStorage";
import { Switch, cn } from "@d-party/ui";
import { DEFAULT_ROOM_ICON, ROOM_ICONS } from "@d-party/ui/room-icons";

import type { PanelLayout, TabValue } from "./tabs";

/** 常設ルームの API（Storybook で差し替える）。 */
export interface FixedRoomsApi {
  load: () => Promise<FixedRoomOption[] | null>;
  /** `icon` は react-icons のキー。 */
  create: (name: string, icon: string) => Promise<CreateFixedRoomResult>;
  /** 名前 · アイコンのうち、変えたものだけを送る。 */
  edit: (
    code: string,
    change: { name?: string; icon?: string },
  ) => Promise<boolean>;
  setOwnerOnly: (code: string, ownerOnly: boolean) => Promise<boolean>;
  clearBookmark: (code: string) => Promise<boolean>;
  clearHistory: (code: string) => Promise<boolean>;
  rotate: (code: string) => Promise<boolean>;
  remove: (code: string) => Promise<boolean>;
  forget: (code: string) => Promise<void>;
}

const DEFAULT_API: FixedRoomsApi = {
  load: fetchFixedRoomOptions,
  create: createFixedRoom,
  edit: updateFixedRoom,
  setOwnerOnly: (code, ownerOnly) =>
    updateFixedRoom(code, { load_by_owner_only: ownerOnly }),
  clearBookmark: (code) => updateFixedRoom(code, { clear_bookmark: true }),
  clearHistory: clearFixedRoomHistory,
  rotate: rotateFixedRoom,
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
  const [request, setRequest] = useState(() => ({ id: 0, rooms: api.load() }));
  const reload = (): void =>
    setRequest((previous) => ({ id: previous.id + 1, rooms: api.load() }));

  return (
    <div className="flex flex-col gap-4">
      {/* 一覧が長くてもスクロールせずに押せるよう、上に置く。 */}
      {layout === "popup" && <OpenInSettingsTab />}
      {layout === "page" && (
        <div className="flex gap-2.5 rounded-lg border border-border bg-muted/30 p-3 text-xs leading-relaxed text-muted-foreground">
          <Sofa
            className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-300"
            aria-hidden
          />
          <p>
            いつも同じ URL
            で集まれるルームです。動画のページのサイドバーにある「常設ルームに読み込む」で、見る話を結び付けます。全員が抜けても、最後に見ていた話と位置を覚えています。
          </p>
        </div>
      )}
      <Suspense
        fallback={
          <div className="flex items-center justify-center gap-2 py-10 text-xs text-muted-foreground">
            <LoaderCircle className="size-4 animate-spin" aria-hidden />
            読み込んでいます…
          </div>
        }
      >
        <Rooms
          key={request.id}
          rooms={request.rooms}
          api={api}
          layout={layout}
          onChanged={reload}
        />
      </Suspense>
    </div>
  );
}

function Rooms({
  rooms: promise,
  api,
  layout,
  onChanged,
}: {
  rooms: Promise<FixedRoomOption[] | null>;
  api: FixedRoomsApi;
  layout: PanelLayout;
  onChanged: () => void;
}): React.JSX.Element {
  const rooms = use(promise);
  if (rooms === null) {
    return (
      <div className="flex flex-col items-center gap-3 py-6 text-center">
        <p className="text-xs text-muted-foreground">
          常設ルームを取得できませんでした。
        </p>
        <Button variant="outline" size="sm" onClick={onChanged}>
          <RefreshCw aria-hidden /> もう一度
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
        <RoomGroup title="オーナーの常設ルーム" rooms={owned} />
      )}
      {visited.length > 0 && (
        <RoomGroup title="入ったことのある常設ルーム" rooms={visited} />
      )}
    </>
  );
}

function RoomGroup({
  title,
  rooms,
}: {
  title: string;
  rooms: FixedRoomOption[];
}): React.JSX.Element {
  const headingId = useId();
  return (
    <section className="flex flex-col gap-2" aria-labelledby={headingId}>
      <h3 id={headingId} className="text-sm font-semibold">
        {title}
      </h3>
      {rooms.map((room) => (
        <div
          key={room.code}
          className="flex items-center gap-2 rounded-lg border border-border px-3 py-2"
        >
          <RoomSummary room={room} />
          <CopyUrlButton code={room.code} />
        </div>
      ))}
    </section>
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
        void openOptionsSection(section).finally(() => window.close())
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
      <section className="flex flex-col gap-2" aria-labelledby="fixed-owned">
        <h3
          id="fixed-owned"
          className="flex items-center justify-between text-sm font-semibold"
        >
          オーナーの常設ルーム
          <span className="text-xs font-normal tabular-nums text-muted-foreground">
            {owned.length} / {MAX_OWNED_FIXED_ROOMS}
          </span>
        </h3>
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
        <p className="flex gap-1.5 text-[11px] leading-relaxed text-muted-foreground">
          <KeyRound className="mt-0.5 size-3 shrink-0" aria-hidden />
          オーナーかどうかは、この拡張機能が持つ鍵で見分けます。Chrome
          の同期を有効にしていれば、同じアカウントの別のパソコンでも管理できます。拡張機能を削除すると鍵も消え、管理できなくなります（常設ルームは
          URL で使い続けられます）。
        </p>
      </section>

      {visited.length > 0 && (
        <section
          className="flex flex-col gap-2 border-t border-border pt-4"
          aria-labelledby="fixed-visited"
        >
          <h3 id="fixed-visited" className="text-sm font-semibold">
            入ったことのある常設ルーム
          </h3>
          {visited.map((room) => (
            <div
              key={room.code}
              className="flex items-center gap-2 rounded-lg border border-border px-3 py-2"
            >
              <RoomSummary room={room} />
              <CopyUrlButton code={room.code} />
              <IconButton
                label="一覧から外す"
                onClick={() => void api.forget(room.code).then(onChanged)}
              >
                <X aria-hidden />
              </IconButton>
            </div>
          ))}
        </section>
      )}
    </>
  );
}

function statusText(room: FixedRoomOption): string {
  switch (room.state) {
    case "live":
      return `${room.members > 0 ? `${room.members}人が視聴中` : "まだ誰もいません"}${room.bookmark ? `：${room.bookmark.title}` : ""}`;
    case "idle":
      return room.bookmark ? `前回：${room.bookmark.title}` : "誰もいません";
    case "empty":
      return "何も読み込まれていません";
  }
}

function RoomSummary({ room }: { room: FixedRoomOption }): React.JSX.Element {
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2.5">
      <RoomIconTile iconKey={room.icon} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-1.5 text-sm font-semibold">
          <span className="truncate">{room.name}</span>
          {room.loadByOwnerOnly && (
            <Lock
              className="size-3 shrink-0 text-muted-foreground"
              aria-label="オーナーだけが読み込める"
            />
          )}
        </span>
        <span className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
          <span
            aria-hidden
            className={cn(
              "size-1.5 shrink-0 rounded-full",
              room.state === "live"
                ? "bg-emerald-500"
                : "bg-muted-foreground/60",
            )}
          />
          <span className="truncate">{statusText(room)}</span>
        </span>
      </div>
    </div>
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

  const run = async (action: () => Promise<boolean>): Promise<void> => {
    setBusy(true);
    setFailed(false);
    const ok = await action();
    setBusy(false);
    setConfirm(null);
    if (ok) onChanged();
    else setFailed(true);
  };

  return (
    <div className="flex flex-col gap-2.5 rounded-lg border border-border p-3">
      <div className="flex items-center gap-2">
        {editing ? (
          <EditForm
            room={room}
            onCancel={() => setEditing(false)}
            onSave={(change) => run(() => api.edit(room.code, change))}
          />
        ) : (
          <>
            <RoomSummary room={room} />
            <CopyUrlButton code={room.code} />
            <IconButton
              label="名前とアイコンを変える"
              onClick={() => setEditing(true)}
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
              ? "常設ルームを削除します。見た話の履歴も消え、URL は使えなくなります。視聴中の人は退室になります。"
              : "新しい URL にします。今の URL は使えなくなります（視聴中の人はそのまま見られます）。"}
          </p>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="outline"
              className="flex-1"
              onClick={() => setConfirm(null)}
            >
              やめる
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
              {confirm === "remove" ? "削除する" : "作り直す"}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          <SmallAction
            disabled={busy || room.bookmark === null}
            onClick={() => void run(() => api.clearBookmark(room.code))}
            title="何も読み込まれていない状態へ戻す（履歴は残る）"
          >
            <RotateCcw aria-hidden /> しおりを外す
          </SmallAction>
          <SmallAction
            disabled={busy}
            onClick={() => void run(() => api.clearHistory(room.code))}
            title="見た話の履歴を消す（しおりは残る）"
          >
            <Eraser aria-hidden /> 履歴を消す
          </SmallAction>
          <SmallAction disabled={busy} onClick={() => setConfirm("rotate")}>
            <RefreshCw aria-hidden /> URL を作り直す
          </SmallAction>
          <SmallAction
            disabled={busy}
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
    <Button
      variant="ghost"
      size="icon"
      className="size-7 shrink-0"
      aria-label={label}
      title={label}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

function CopyUrlButton({ code }: { code: string }): React.JSX.Element {
  const [copied, flagCopied] = useTransientFlag(1200);
  const url = roomUrl(code);
  return (
    <IconButton
      label={copied ? "コピーしました" : "URL をコピー"}
      onClick={() =>
        void navigator.clipboard
          .writeText(url)
          .then(flagCopied, () => undefined)
      }
    >
      {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
    </IconButton>
  );
}

const NAME_ERROR = `名前は 1〜${FIXED_ROOM_NAME_MAX_LENGTH} 文字で、改行などは使えません。`;

/** 名前とアイコンを変える。アイコンは一覧で選び、名前と一緒に「保存」で送る（書き込みの回数を抑える）。 */
function EditForm({
  room,
  onSave,
  onCancel,
}: {
  room: FixedRoomOption;
  onSave: (change: { name?: string; icon?: string }) => Promise<void>;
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
        void onSave(change).then(onCancel);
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
          className="h-8 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
          やめる
        </Button>
        <Button type="submit" size="sm">
          保存
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-[11px] text-destructive">
          {NAME_ERROR}
        </p>
      )}
    </form>
  );
}

const CREATE_ERRORS: Record<
  Exclude<CreateFixedRoomResult, { ok: true }>["reason"],
  string
> = {
  limit: `常設ルームは ${MAX_OWNED_FIXED_ROOMS} つまで作れます。使わないものを削除してください。`,
  invalid: NAME_ERROR,
  failed: "作れませんでした。時間をおいてもう一度お試しください。",
};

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
  const [name, setName] = useState("");
  const [icon, setIcon] = useState(DEFAULT_ROOM_ICON);
  const [pickingIcon, setPickingIcon] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (full) {
    return (
      <p className="text-[11px] text-muted-foreground">{CREATE_ERRORS.limit}</p>
    );
  }

  return (
    <form
      className="flex flex-col gap-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        const cleaned = cleanFixedRoomName(name);
        if (cleaned === null) {
          setError(NAME_ERROR);
          return;
        }
        setBusy(true);
        setError(null);
        void create(cleaned, icon).then((result) => {
          setBusy(false);
          if (result.ok) {
            setName("");
            setIcon(DEFAULT_ROOM_ICON);
            setPickingIcon(false);
            onCreated();
          } else {
            setError(CREATE_ERRORS[result.reason]);
          }
        });
      }}
    >
      <label htmlFor={inputId} className="sr-only">
        新しい常設ルームの名前
      </label>
      <div className="flex items-center gap-1.5">
        <RoomIconButton
          iconKey={icon}
          open={pickingIcon}
          controls={iconsId}
          onClick={() => setPickingIcon((value) => !value)}
        />
        <input
          id={inputId}
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={FIXED_ROOM_NAME_MAX_LENGTH}
          placeholder="新しい常設ルームの名前"
          autoComplete="off"
          className="h-8 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
        <Button type="submit" size="sm" disabled={busy || name.trim() === ""}>
          {busy ? (
            <LoaderCircle className="animate-spin" aria-hidden />
          ) : (
            <Plus aria-hidden />
          )}
          作る
        </Button>
      </div>
      {pickingIcon && (
        <div id={iconsId}>
          <IconPicker
            icons={ROOM_ICONS}
            value={icon}
            onChange={(key) => {
              setIcon(key);
              setPickingIcon(false);
            }}
            label="新しい常設ルームのアイコン"
            accent="amber"
          />
        </div>
      )}
      {error && (
        <p role="alert" className="text-[11px] text-destructive">
          {error}
        </p>
      )}
    </form>
  );
}
