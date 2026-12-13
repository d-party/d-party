import {
  ArrowLeft,
  CircleQuestionMark,
  Clapperboard,
  LoaderCircle,
  Plus,
  RefreshCw,
  TriangleAlert,
} from "lucide-react";
import { Suspense, use, useId, useState, useTransition } from "react";

import {
  FixedRoomFormError,
  FixedRoomIconChoices,
  FixedRoomNameRow,
  useFixedRoomCreateForm,
} from "@/components/FixedRoomCreateFields";
import { FixedRoomSummary } from "@/components/FixedRoomSummary";
import { Button } from "@/components/ui/button";
import {
  FIXED_ROOM_CREATE_ERRORS,
  type FixedRoomOption,
  type FixedRoomSource,
  MAX_OWNED_FIXED_ROOMS,
  canLoad,
  replacesWatchers,
} from "@/domain/fixedRooms";
import { Tooltip, TooltipContent, TooltipTrigger, cn } from "@d-party/ui";
import { Loader } from "@d-party/ui/loader";

export interface FixedRoomPickerProps {
  source: FixedRoomSource;
  onLoad: (option: FixedRoomOption) => void;
  onBack: () => void;
  /** 読み込む話（確かめるときに見せる）。 */
  episodeTitle: string;
  /** 読み込めない理由（メンテナンス中 · 拡張機能が古い）。無ければ null。 */
  disabledReason: string | null;
  /** 押された後、確認の結果を待っている。 */
  pending: boolean;
}

/**
 * 「常設ルームに読み込む」。読み込み先を選び、今の話をその常設ルームの新しい集まりにする。
 *
 * 一覧は開いたときに 1 度だけ取る（作ったら取り直す）。見ている人がいる常設ルームへ読み込むときは、
 * 全員が移動することを確かめてから読み込む。
 */
export function FixedRoomPicker({
  source,
  onBack,
  ...props
}: FixedRoomPickerProps): React.JSX.Element {
  // Promise は描画のたびに作らない（開いたとき · 作った後に取り直すときだけ）。
  const [request, setRequest] = useState(() => ({
    id: 0,
    options: source.load(),
    select: null as string | null,
  }));
  // 取り直している間は、今の一覧を出したままにする（読み込み中の表示に戻さない）。
  const [reloading, startReload] = useTransition();
  const reload = (select: string | null = null): void =>
    startReload(() =>
      setRequest((previous) => ({
        id: previous.id + 1,
        options: source.load(),
        select,
      })),
    );

  return (
    <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-4">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onBack}
          aria-label="ルームの作成へ戻る"
          className="flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ArrowLeft className="size-4" aria-hidden />
        </button>
        <p className="text-sm font-semibold">常設ルームに読み込む</p>
        {/* 説明は ? に重ねたときだけ出す（一覧の上に文を置かない）。 */}
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label="常設ルームとは"
              className="flex size-6 items-center justify-center rounded-full text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <CircleQuestionMark className="size-4" aria-hidden />
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom" className="max-w-64 leading-relaxed">
            いつも同じ URL
            で集まれるルームに、この話を読み込みます。作品を替えても URL
            は変わりません。
          </TooltipContent>
        </Tooltip>
      </div>
      <Suspense
        fallback={
          // 公開サイトのロビーの「ルームに接続しています」と同じ表示（文言は出さず、読み上げだけ）。
          <div className="flex flex-1 items-center justify-center py-10">
            <Loader label="常設ルームを読み込んでいます" />
          </div>
        }
      >
        <PickerBody
          key={request.id}
          options={request.options}
          initialSelect={request.select}
          create={source.create}
          reloading={reloading}
          onReload={reload}
          {...props}
        />
      </Suspense>
    </div>
  );
}

function PickerBody({
  options: promise,
  initialSelect,
  create,
  reloading,
  onReload,
  onLoad,
  episodeTitle,
  disabledReason,
  pending,
}: Omit<FixedRoomPickerProps, "source" | "onBack"> & {
  options: Promise<FixedRoomOption[] | null>;
  initialSelect: string | null;
  create: FixedRoomSource["create"];
  /** 一覧を取り直している間（今の一覧を出したまま）。重ねて取り直させない。 */
  reloading: boolean;
  onReload: (select?: string | null) => void;
}): React.JSX.Element {
  const options = use(promise);
  const [selected, setSelected] = useState<string | null>(
    () =>
      initialSelect ?? options?.find((option) => canLoad(option))?.code ?? null,
  );
  const [confirming, setConfirming] = useState(false);

  if (options === null) {
    return (
      <div className="flex flex-col items-center gap-3 py-8 text-center">
        <p className="text-xs text-muted-foreground">
          常設ルームの一覧を取得できませんでした。
        </p>
        <Button
          variant="outline"
          size="sm"
          disabled={reloading}
          aria-busy={reloading}
          onClick={() => onReload()}
        >
          <RefreshCw className={cn(reloading && "animate-spin")} aria-hidden />
          もう一度
        </Button>
      </div>
    );
  }

  const chosen = options.find((option) => option.code === selected) ?? null;
  const owned = options.filter((option) => option.owned).length;

  if (confirming && chosen) {
    return (
      <ConfirmReplace
        option={chosen}
        episodeTitle={episodeTitle}
        disabled={disabledReason !== null || pending}
        onConfirm={() => onLoad(chosen)}
        onCancel={() => setConfirming(false)}
      />
    );
  }

  const load = (): void => {
    if (!chosen) return;
    if (replacesWatchers(chosen)) setConfirming(true);
    else onLoad(chosen);
  };

  return (
    <>
      {options.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border px-3 py-4 text-center text-xs leading-relaxed text-muted-foreground">
          常設ルームはまだありません。作るか、ほかの人の常設ルームの URL
          を開くと、ここに出ます。
        </p>
      ) : (
        <div
          role="radiogroup"
          aria-label="読み込む常設ルーム"
          className="flex flex-col gap-1.5"
        >
          {options.map((option) => (
            <OptionRow
              key={option.code}
              option={option}
              checked={option.code === selected}
              onSelect={() => setSelected(option.code)}
            />
          ))}
        </div>
      )}

      <CreateFixedRoomForm
        create={create}
        full={owned >= MAX_OWNED_FIXED_ROOMS}
        onCreated={(room) => onReload(room.code)}
      />

      <div className="mt-auto flex flex-col gap-1.5 pt-2">
        <Button
          className="w-full"
          disabled={
            !chosen || !canLoad(chosen) || disabledReason !== null || pending
          }
          aria-busy={pending}
          onClick={load}
        >
          {pending ? (
            <>
              <LoaderCircle className="animate-spin" aria-hidden />
              確認しています…
            </>
          ) : chosen ? (
            <span className="truncate">「{chosen.name}」に読み込む</span>
          ) : (
            "常設ルームを選んでください"
          )}
        </Button>
        {disabledReason && (
          <p className="text-center text-[11px] text-muted-foreground">
            {disabledReason}
          </p>
        )}
      </div>
    </>
  );
}

function OptionRow({
  option,
  checked,
  onSelect,
}: {
  option: FixedRoomOption;
  checked: boolean;
  onSelect: () => void;
}): React.JSX.Element {
  const loadable = canLoad(option);
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      disabled={!loadable}
      onClick={onSelect}
      className={cn(
        "flex w-full items-center gap-2.5 rounded-lg border px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60",
        checked
          ? "border-amber-500/70 bg-amber-500/10"
          : "border-border hover:bg-muted/60",
      )}
    >
      <FixedRoomSummary option={option} forLoading />
    </button>
  );
}

/** ページのキー操作（スペースで再生 · 停止など）に、入力中のキーを渡さない。 */
const keepKeysInside = (event: React.KeyboardEvent): void =>
  event.stopPropagation();

function CreateFixedRoomForm({
  create,
  full,
  onCreated,
}: {
  create: FixedRoomSource["create"];
  /** もう作れない（上限に達している）。 */
  full: boolean;
  onCreated: (room: FixedRoomOption) => void;
}): React.JSX.Element {
  const inputId = useId();
  const iconsId = useId();
  const [open, setOpen] = useState(false);
  const form = useFixedRoomCreateForm(create, (room) => {
    setOpen(false);
    onCreated(room);
  });

  if (!open) {
    return (
      <Button
        variant="ghost"
        size="sm"
        className="w-full text-muted-foreground"
        disabled={full}
        title={full ? FIXED_ROOM_CREATE_ERRORS.limit : undefined}
        onClick={() => setOpen(true)}
      >
        <Plus aria-hidden /> 新しい常設ルームを作る
      </Button>
    );
  }

  return (
    // 入力欄 · アイコンの一覧のキーは、ページへ渡さない（スペースで再生 · 停止が切り替わる）。
    <form
      onSubmit={(event) => void form.submit(event)}
      onKeyDown={keepKeysInside}
      onKeyUp={keepKeysInside}
      className="flex flex-col gap-2 rounded-lg border border-border p-3"
    >
      <label htmlFor={inputId} className="text-xs font-semibold">
        新しい常設ルームの名前とアイコン
      </label>
      <FixedRoomNameRow
        form={form}
        inputId={inputId}
        iconsId={iconsId}
        placeholder="例：金曜アニメ会"
        className="gap-2"
      />
      <FixedRoomIconChoices
        form={form}
        iconsId={iconsId}
        className="max-h-36"
      />
      <p className="text-[11px] leading-snug text-muted-foreground">
        名前は共有したリンクのプレビューにも出ます。
      </p>
      <FixedRoomFormError message={form.error} />
      <div className="flex gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="flex-1"
          // 送っている間は閉じさせない（閉じた後に返った失敗が、次に開いたときに出る）。
          disabled={form.busy}
          onClick={() => {
            setOpen(false);
            form.reset();
          }}
        >
          キャンセル
        </Button>
        <Button
          type="submit"
          size="sm"
          className="flex-1"
          disabled={!form.canSubmit}
        >
          {form.busy ? (
            <LoaderCircle className="animate-spin" aria-hidden />
          ) : null}
          作成
        </Button>
      </div>
    </form>
  );
}

function ConfirmReplace({
  option,
  episodeTitle,
  disabled,
  onConfirm,
  onCancel,
}: {
  option: FixedRoomOption;
  episodeTitle: string;
  disabled: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}): React.JSX.Element {
  return (
    <div className="flex flex-1 flex-col gap-3">
      <div
        role="alert"
        className="flex gap-2.5 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs leading-relaxed"
      >
        <TriangleAlert
          className="mt-px size-4 shrink-0 text-amber-700 dark:text-amber-400"
          aria-hidden
        />
        <p>
          「{option.name}」では今
          <strong className="font-semibold"> {option.members}人 </strong>が
          {option.bookmark ? `「${option.bookmark.title}」を` : ""}
          見ています。読み込むと、
          <strong className="font-semibold">全員がこの話へ移動します。</strong>
        </p>
      </div>
      <div className="flex flex-col gap-0.5 rounded-lg border border-border px-3 py-2">
        <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
          <Clapperboard className="size-3" aria-hidden /> 読み込む話
        </span>
        <span className="text-[13px] font-semibold">
          {episodeTitle || "この話"}
        </span>
      </div>
      <div className="mt-auto flex flex-col gap-2 pt-2">
        <Button className="w-full" disabled={disabled} onClick={onConfirm}>
          差し替えて読み込む
        </Button>
        <Button variant="outline" className="w-full" onClick={onCancel}>
          キャンセル
        </Button>
      </div>
    </div>
  );
}
