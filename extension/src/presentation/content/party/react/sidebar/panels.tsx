import {
  CircleArrowUp,
  Crown,
  ExternalLink,
  LoaderCircle,
  LogOut,
  PartyPopper,
  Plus,
  Sofa,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { UserAvatar } from "@/components/UserAvatar";
import type { RoomSettings as RoomSettingsValue } from "@/domain/roomSettings";
import { DOCS_URL } from "@/infrastructure/env";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@d-party/ui";

import type { SidebarState } from "../sidebarStore";
import { RoomSettings } from "./RoomSettings";

const DELETE_HOLD_MS = 3000;
const DELETE_HOLD_SECONDS = DELETE_HOLD_MS / 1000;
const DELETE_LABEL = `ルームを削除（${DELETE_HOLD_SECONDS}秒長押し）`;
const END_SESSION_LABEL = `視聴を終わる（${DELETE_HOLD_SECONDS}秒長押し）`;

function OwnerBadge(): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-amber-400 text-amber-950">
          <Crown className="size-3" aria-hidden />
          <span className="sr-only">オーナー</span>
        </span>
      </TooltipTrigger>
      <TooltipContent>オーナー</TooltipContent>
    </Tooltip>
  );
}

/** 公開サイトの利用マニュアルの、拡張機能のアップデートのしかた。 */
const UPDATE_HELP_URL = `${DOCS_URL}/troubleshooting#outdated`;

/**
 * 拡張機能が backend の求める版に届いていないときの案内。ルームを作成できない理由と、
 * アップデートのしかた（マニュアル）を出す。
 */
function UpdateRequiredNotice(): React.JSX.Element {
  return (
    <div
      role="alert"
      className="flex gap-2.5 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-left text-xs leading-relaxed"
    >
      <CircleArrowUp
        className="mt-px size-4 shrink-0 text-amber-700 dark:text-amber-400"
        aria-hidden
      />
      <div className="min-w-0">
        <p className="font-semibold text-amber-700 dark:text-amber-400">
          拡張機能が最新ではありません
        </p>
        <p className="mt-1 text-muted-foreground">
          この版の d-party
          ではルームを作成できません。最新版にアップデートしてから、このページを読み込み直してください。
        </p>
        <a
          href={UPDATE_HELP_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-1.5 inline-flex items-center gap-1 rounded-sm font-medium text-primary underline decoration-primary/60 underline-offset-2 transition-colors hover:decoration-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          アップデートのしかた
          <ExternalLink className="size-3" aria-hidden />
        </a>
      </div>
    </div>
  );
}

/**
 * ルームを作れない（常設ルームに読み込めない）理由。作れるなら null。アップデートは利用者が自分で
 * 直せるので、メンテナンスより先に知らせる。
 */
export function createDisabledReason({
  updateRequired,
  maintenance,
}: {
  updateRequired?: boolean;
  maintenance?: boolean;
}): string | null {
  if (updateRequired) return "拡張機能のアップデートが必要です";
  return maintenance ? "メンテナンス中です" : null;
}

export function CreatePanel({
  onCreateRoom,
  onOpenFixedRooms,
  maintenance = false,
  updateRequired = false,
  pending = false,
  draftSettings,
  onChangeDraftSettings,
}: {
  onCreateRoom: () => void;
  /** 「常設ルームに読み込む」の画面を開く。省くとボタンを出さない。 */
  onOpenFixedRooms?: () => void;
  /** ヘルスチェックが通っていない間は作成させない。 */
  maintenance?: boolean;
  /** 拡張機能が backend の求める版に届いていなければ作成させず、アップデートを促す。 */
  updateRequired?: boolean;
  /** 押された後、確認の結果を待っている。重ねて押させない。 */
  pending?: boolean;
  draftSettings: RoomSettingsValue;
  onChangeDraftSettings: (next: RoomSettingsValue) => void;
}): React.JSX.Element {
  const disabledReason = createDisabledReason({ updateRequired, maintenance });
  return (
    // `m-auto` で、短いときは縦中央、伸びたら上からスクロールする。
    <div className="flex flex-1 flex-col overflow-y-auto p-6">
      <div className="m-auto flex w-full flex-col gap-4">
        <div className="flex flex-col items-center gap-3 text-center">
          <PartyPopper className="size-8 text-red-600" aria-hidden />
          <div>
            <p className="text-sm font-semibold">パーティールームを作成</p>
            <p className="mt-1 text-xs text-muted-foreground">
              パーティーを主催して、みんなで同時に鑑賞しよう！
            </p>
          </div>
        </div>

        <Accordion type="single" collapsible className="w-full">
          <AccordionItem value="advanced" className="border-b-0">
            <AccordionTrigger className="justify-center text-muted-foreground hover:text-foreground hover:no-underline">
              <Plus
                className="size-4 transition-transform group-data-[state=open]:rotate-45"
                aria-hidden
              />
              詳細設定
            </AccordionTrigger>
            <AccordionContent>
              <RoomSettings
                value={draftSettings}
                onChange={onChangeDraftSettings}
              />
            </AccordionContent>
          </AccordionItem>
        </Accordion>

        {updateRequired && <UpdateRequiredNotice />}

        {disabledReason ? (
          <Tooltip>
            {/* disabled のボタンは hover を拾わないので、外側の span をトリガにする。 */}
            <TooltipTrigger asChild>
              <span tabIndex={0} className="block w-full cursor-not-allowed">
                <Button disabled className="w-full">
                  ルームを作成
                </Button>
              </span>
            </TooltipTrigger>
            <TooltipContent>{disabledReason}</TooltipContent>
          </Tooltip>
        ) : (
          <Button
            onClick={onCreateRoom}
            disabled={pending}
            aria-busy={pending}
            className="w-full"
          >
            {pending ? (
              <>
                <LoaderCircle className="animate-spin" aria-hidden />
                確認しています…
              </>
            ) : (
              "ルームを作成"
            )}
          </Button>
        )}

        {onOpenFixedRooms && (
          <div className="flex flex-col gap-2">
            <div
              className="flex items-center gap-2.5 text-[11px] text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border"
              aria-hidden
            >
              または
            </div>
            <Button
              variant="outline"
              className="w-full border-amber-500/50 text-amber-700 hover:text-amber-700 dark:text-amber-300 dark:hover:text-amber-300"
              onClick={onOpenFixedRooms}
            >
              <Sofa aria-hidden /> 常設ルームに読み込む
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

export function UsersPanel({
  state,
}: {
  state: SidebarState;
}): React.JSX.Element {
  if (state.users.length === 0) {
    return <EmptyHint text="参加者はいません" />;
  }
  return (
    <div className="px-1">
      <p className="mb-2 text-xs text-muted-foreground">
        {state.users.length}人が参加中
      </p>
      <ul className="flex flex-col gap-1">
        {state.users.map((user) => {
          const isSelf = user.user_id === state.selfUserId;
          const isOwner = user.is_host === true;
          return (
            <li
              key={user.user_id}
              className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-muted/60"
            >
              <UserAvatar
                iconKey={user.user_icon}
                className="size-4 shrink-0 text-red-600"
              />
              <span className="truncate">{user.user_name}</span>
              {/* you と owner が両方付く場合は you を左、owner を右に並べる。 */}
              {(isSelf || isOwner) && (
                <span className="ml-auto flex shrink-0 items-center gap-1">
                  {isSelf && (
                    <span className="rounded-full bg-red-600 px-1.5 py-0.5 text-[10px] font-semibold uppercase leading-none text-white">
                      you
                    </span>
                  )}
                  {isOwner && <OwnerBadge />}
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function ControlPanel({
  onLeave,
  onDeleteRoom,
  isOwner,
  fixedRoom = false,
  roomSettings,
  onChangeRoomSettings,
}: {
  onLeave: () => void;
  onDeleteRoom: () => void;
  isOwner: boolean;
  /** 常設ルームの集まり。ルームを消しても常設ルームは残るので、「今回の視聴を終わる」と言う。 */
  fixedRoom?: boolean;
  roomSettings: RoomSettingsValue;
  onChangeRoomSettings: (next: RoomSettingsValue) => void;
}): React.JSX.Element {
  return (
    <div className="flex flex-col gap-8 px-1 pb-3 pt-6">
      <div className="flex flex-col gap-3">
        <div>
          <p className="text-sm font-semibold">ルームから退室</p>
          <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
            退室するとサイドバーが閉じます。
          </p>
        </div>
        <Button
          variant="destructive"
          size="lg"
          className="w-full gap-1.5"
          onClick={onLeave}
        >
          <LogOut className="size-4" aria-hidden /> 退室する
        </Button>
      </div>

      {isOwner && (
        <div className="flex flex-col gap-3 border-t border-border pt-6">
          <div>
            <div className="flex items-center gap-1.5">
              <p className="text-sm font-semibold">
                {fixedRoom ? "今回の視聴を終わる" : "ルームを削除"}
              </p>
              <OwnerBadge />
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
              {fixedRoom
                ? "オーナーのみが実行できます。全員が退室になります。常設ルームは残り、同じ URL から続きを見られます。"
                : "オーナーのみが実行できます。全員が退室になります。"}
            </p>
          </div>
          <HoldToDeleteButton
            onConfirm={onDeleteRoom}
            label={fixedRoom ? END_SESSION_LABEL : DELETE_LABEL}
            holdingLabel={fixedRoom ? "押し続けて終了" : "押し続けて削除"}
          />
        </div>
      )}

      {/* 非オーナーには現在値を read-only で見せる。 */}
      <div className="flex flex-col gap-3 border-t border-border pt-6">
        <div className="flex items-center gap-1.5">
          <p className="text-sm font-semibold">詳細設定</p>
          {isOwner ? (
            <OwnerBadge />
          ) : (
            <span className="text-[11px] text-muted-foreground">
              （オーナーのみ変更可能）
            </span>
          )}
        </div>
        <RoomSettings
          value={roomSettings}
          onChange={onChangeRoomSettings}
          disabled={!isOwner}
        />
      </div>
    </div>
  );
}

/** 長押しで {@link onConfirm} を呼ぶ。押している間、背景が左から満ちる。 */
function HoldToDeleteButton({
  onConfirm,
  label = DELETE_LABEL,
  holdingLabel = "押し続けて削除",
}: {
  onConfirm: () => void;
  label?: string;
  /** 押している間の文言（残り秒数の前）。 */
  holdingLabel?: string;
}): React.JSX.Element {
  const [progress, setProgress] = useState(0);
  const rafRef = useRef<number | null>(null);
  const startRef = useRef<number | null>(null);
  const firedRef = useRef(false);

  const cancelHold = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    startRef.current = null;
    setProgress(0);
  }, []);

  const startHold = useCallback(() => {
    if (rafRef.current !== null) return;
    firedRef.current = false;
    startRef.current = null;
    const loop = (timestamp: number): void => {
      if (startRef.current === null) startRef.current = timestamp;
      const ratio = Math.min(
        1,
        (timestamp - startRef.current) / DELETE_HOLD_MS,
      );
      setProgress(ratio);
      if (ratio >= 1) {
        rafRef.current = null;
        startRef.current = null;
        if (!firedRef.current) {
          firedRef.current = true;
          onConfirm();
        }
        setProgress(0);
        return;
      }
      rafRef.current = requestAnimationFrame(loop);
    };
    rafRef.current = requestAnimationFrame(loop);
  }, [onConfirm]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  const holding = progress > 0;
  const remaining = Math.ceil((1 - progress) * DELETE_HOLD_SECONDS);

  return (
    <button
      type="button"
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        startHold();
      }}
      onPointerUp={cancelHold}
      onPointerLeave={cancelHold}
      onPointerCancel={cancelHold}
      aria-label={label}
      className="relative h-10 w-full cursor-pointer select-none overflow-hidden rounded-md border border-destructive/60 bg-destructive/10 px-3 text-sm font-semibold text-destructive transition-all duration-150 ease-out hover:bg-destructive/15 hover:-translate-y-0.5 hover:shadow-sm active:translate-y-0 active:shadow-none"
    >
      <span
        className="absolute inset-y-0 left-0 bg-destructive/30"
        style={{ width: `${progress * 100}%` }}
        aria-hidden
      />
      <span className="relative z-10 flex items-center justify-center gap-1.5">
        <Trash2 className="size-4" aria-hidden />
        {holding ? `${holdingLabel}… ${remaining}` : label}
      </span>
    </button>
  );
}

export function EmptyHint({ text }: { text: string }): React.JSX.Element {
  return (
    <p className="px-2 py-6 text-center text-xs text-muted-foreground">
      {text}
    </p>
  );
}
