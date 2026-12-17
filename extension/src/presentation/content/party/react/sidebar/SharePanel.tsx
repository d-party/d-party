import { Check, Copy, Timer } from "lucide-react";
import { FaEnvelope, FaFacebookF, FaXTwitter } from "react-icons/fa6";
import { SiLine } from "react-icons/si";

import {
  CopiedAnnouncement,
  CopiedLabel,
  useCopy,
} from "@/components/CopyFeedback";
import { RoomIconTile } from "@/components/RoomIconTile";
import { Button } from "@/components/ui/button";
import type { StreamingService } from "@/domain/settings";
import { FACEBOOK_APP_ID } from "@/infrastructure/env";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  cn,
} from "@d-party/ui";

import type { SidebarState } from "../sidebarStore";

/** ロビーのタイマー画面。共有リンク（`/room?code=…`）に `timer=true` を足す。 */
function timerUrl(shareUrl: string): string {
  if (!shareUrl) return "";
  const url = new URL(shareUrl);
  url.searchParams.set("timer", "true");
  return url.toString();
}

/** コピーできた欄の、文字の入れ替わりの動き（URL が消え、「コピーしました」が右から寄って出る）。 */
const COPIED_SWAP_MOTION =
  "motion-safe:duration-[280ms] motion-safe:ease-[cubic-bezier(0.3,0,0.1,1)]";

/**
 * The URL with a copy icon; the whole field is the button. Extra props reach the `<button>` (for `TooltipTrigger asChild`).
 * コピーできたら、欄の中を緑の「コピーしました」に替える（押した後はツールチップが閉じるので、欄そのもので知らせる）。
 * 色はその場で替わり、光の帯が右から左へ一度だけ走る。URL と「コピーしました」は両方置いたままにして透明度で
 * 入れ替える（戻るときも同じ動きで戻すため。読み上げは `CopiedAnnouncement` が受け持つ）。
 */
function CopyField({
  url,
  placeholder,
  copied,
  ...props
}: React.ComponentProps<"button"> & {
  url: string;
  placeholder: string;
  copied: boolean;
}): React.JSX.Element {
  return (
    <button
      type="button"
      disabled={!url}
      className={cn(
        "relative flex w-full items-center gap-1.5 overflow-hidden rounded-lg border bg-muted/40 p-1.5 text-left transition-colors hover:bg-muted/70 disabled:cursor-not-allowed disabled:opacity-60",
        copied &&
          "border-emerald-500/50 bg-emerald-500/10 hover:bg-emerald-500/10",
      )}
      {...props}
    >
      <span className="relative min-w-0 flex-1 px-1 text-xs">
        <span
          className={cn(
            "block truncate motion-safe:transition-opacity",
            COPIED_SWAP_MOTION,
            copied && "opacity-0",
          )}
          title={url}
        >
          {url || placeholder}
        </span>
        <CopiedLabel
          aria-hidden
          className={cn(
            "absolute inset-y-0 left-1 font-medium text-emerald-300 motion-safe:transition-[opacity,translate]",
            COPIED_SWAP_MOTION,
            copied ? "opacity-100" : "translate-x-3.5 opacity-0",
          )}
        />
      </span>
      {/* 光の帯。文字の上 · アイコンの下を通る（後ろに置いたアイコンの四角が上に重なる）。 */}
      <span
        aria-hidden
        className={cn(
          "pointer-events-none absolute inset-0 bg-linear-to-r from-transparent via-emerald-400/45 to-transparent opacity-0",
          copied && "motion-safe:animate-copied-sweep",
        )}
      />
      <span
        aria-hidden
        className={cn(
          "relative flex size-7 items-center justify-center rounded-md bg-secondary text-secondary-foreground transition-colors",
          copied && "bg-emerald-600 text-white",
        )}
      >
        {copied ? (
          <Check className="size-4 motion-safe:animate-pop-in" />
        ) : (
          <Copy className="size-4" />
        )}
      </span>
      <CopiedAnnouncement copied={copied} />
    </button>
  );
}

/**
 * サービスごとの、共有の文言に出す名前（「〜で」）· ハッシュタグ · タイマー画面（ロビーの
 * `?timer=true`）の有無。タイマー画面は dアニメストアだけ。
 */
const SHARE_SERVICES: Record<
  StreamingService,
  { on: string; hashtag: string; timer: boolean }
> = {
  "anime-store": {
    on: "dアニメストアで",
    hashtag: "dアニメストア",
    timer: true,
  },
  "dmm-tv": { on: "DMM TV で", hashtag: "DMMTV", timer: false },
};

export function SharePanel({
  state,
  service: serviceKey,
}: {
  state: SidebarState;
  /** どのサービスのルームか。共有リンクにはサービスが載らないので、プレイヤー側から受ける。 */
  service: StreamingService;
}): React.JSX.Element {
  const url = state.shareUrl;
  const { copied, copy } = useCopy(url);
  const service = SHARE_SERVICES[serviceKey];

  const text = `${service.on}『${state.shareTitle}』を一緒に見ませんか？ 拡張機能『d-party』を使ってパーティーに参加してください`;
  const open = (shareUrl: string) =>
    window.open(shareUrl, "", "width=700,height=400");

  return (
    <div className="flex h-full flex-col justify-center gap-5 px-1">
      {state.fixedRoom ? (
        <div className="flex flex-col gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <RoomIconTile
              iconKey={state.fixedRoom.icon}
              className="size-9"
              iconClassName="size-[18px]"
            />
            <p className="flex min-w-0 flex-col">
              <span className="text-[10px] font-medium text-amber-700 dark:text-amber-300">
                常設ルーム
              </span>
              <span className="truncate text-sm font-semibold">
                {state.fixedRoom.name}
              </span>
            </p>
          </div>
          <p className="text-xs text-muted-foreground">
            このリンクは、作品を替えてもずっと同じです
          </p>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          パーティーリンクを共有して友達をルームに招待
        </p>
      )}
      <Tooltip>
        <TooltipTrigger asChild>
          <CopyField
            url={url}
            placeholder="ルーム作成後にリンクが表示されます"
            copied={copied}
            onClick={copy}
            aria-label="リンクをコピー"
          />
        </TooltipTrigger>
        <TooltipContent side="top">リンクをコピー</TooltipContent>
      </Tooltip>

      {service.timer && <TimerUrlAccordion url={timerUrl(url)} />}

      <div className="flex items-center justify-center gap-3">
        <ShareIcon
          label="Xでシェア"
          disabled={!url}
          onClick={() =>
            open(
              "https://twitter.com/intent/tweet?text=" +
                encodeURIComponent(text) +
                "&url=" +
                encodeURIComponent(url) +
                "&hashtags=" +
                encodeURIComponent(`${service.hashtag},dパーティー`),
            )
          }
        >
          <FaXTwitter />
        </ShareIcon>
        <ShareIcon
          label="LINEでシェア"
          disabled={!url}
          onClick={() =>
            open(
              "https://social-plugins.line.me/lineit/share?url=" +
                encodeURIComponent(url),
            )
          }
        >
          <SiLine />
        </ShareIcon>
        <ShareIcon
          label="Facebookでシェア"
          disabled={!url}
          onClick={() =>
            open(
              "https://www.facebook.com/dialog/share?app_id=" +
                FACEBOOK_APP_ID +
                "&href=" +
                encodeURIComponent(url),
            )
          }
        >
          <FaFacebookF />
        </ShareIcon>
        <ShareIcon
          label="メールでシェア"
          disabled={!url}
          onClick={() =>
            open(
              "mailto:?&subject=" +
                encodeURIComponent(`${service.on}一緒にアニメを観ませんか？`) +
                "&body=" +
                encodeURIComponent(text + "\n\n") +
                encodeURIComponent(url + "\n"),
            )
          }
        >
          <FaEnvelope />
        </ShareIcon>
      </div>
    </div>
  );
}

/** タイマー画面の URL（共有リンクに `timer=true` を足したもの）。拡張機能が無くても開ける。 */
function TimerUrlAccordion({ url }: { url: string }): React.JSX.Element {
  const { copied, copy } = useCopy(url);

  return (
    <Accordion type="single" collapsible className="w-full">
      <AccordionItem value="timer" className="border-b-0">
        <AccordionTrigger className="text-muted-foreground hover:text-foreground hover:no-underline">
          <Timer className="size-4" aria-hidden />
          タイマーのみのURL
        </AccordionTrigger>
        <AccordionContent>
          <p className="mb-1.5 text-[11px] leading-snug text-muted-foreground">
            拡張機能なし・dアニメストア不要で、再生中の動画のタイトルと時間だけを表示します。
          </p>
          <CopyField
            url={url}
            placeholder="ルーム作成後にURLが表示されます"
            copied={copied}
            onClick={copy}
            aria-label="タイマーURLをコピー"
          />
        </AccordionContent>
      </AccordionItem>
    </Accordion>
  );
}

function ShareIcon({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          size="icon"
          variant="outline"
          className="size-12 rounded-full [&_svg]:size-5"
          disabled={disabled}
          onClick={onClick}
          aria-label={label}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
