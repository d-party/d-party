import {
  ArrowLeft,
  LoaderCircle,
  Lock,
  Pin,
  Plus,
  RefreshCw,
  TriangleAlert,
} from "lucide-react";
import { Suspense, use, useId, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  type CreateFixedRoomResult,
  FIXED_ROOM_NAME_MAX_LENGTH,
  type FixedRoomOption,
  MAX_OWNED_FIXED_ROOMS,
  canLoad,
  cleanFixedRoomName,
  replacesWatchers,
} from "@/domain/fixedRooms";
import { cn } from "@d-party/ui";

/** サイドバーから固定ルームを扱うための口（`mountSidebar` が background 経由のものを渡す）。 */
export interface FixedRoomSource {
  /** 読み込み先の一覧。取れなければ null。 */
  load: () => Promise<FixedRoomOption[] | null>;
  create: (name: string) => Promise<CreateFixedRoomResult>;
}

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
 * 「固定ルームに読み込む」。読み込み先を選び、今の話をその固定ルームの新しい集まりにする。
 *
 * 一覧は開いたときに 1 度だけ取る（作ったら取り直す）。見ている人がいる固定ルームへ読み込むときは、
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
  const reload = (select: string | null = null): void =>
    setRequest((previous) => ({
      id: previous.id + 1,
      options: source.load(),
      select,
    }));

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
        <p className="text-sm font-semibold">固定ルームに読み込む</p>
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">
        いつも同じ URL で集まれるルームに、この話を読み込みます。作品を替えても
        URL は変わりません。
      </p>
      <Suspense
        fallback={
          <div className="flex flex-1 items-center justify-center gap-2 py-10 text-xs text-muted-foreground">
            <LoaderCircle className="size-4 animate-spin" aria-hidden />
            固定ルームを読み込んでいます…
          </div>
        }
      >
        <PickerBody
          key={request.id}
          options={request.options}
          initialSelect={request.select}
          create={source.create}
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
  onReload,
  onLoad,
  episodeTitle,
  disabledReason,
  pending,
}: Omit<FixedRoomPickerProps, "source" | "onBack"> & {
  options: Promise<FixedRoomOption[] | null>;
  initialSelect: string | null;
  create: FixedRoomSource["create"];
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
          固定ルームの一覧を取得できませんでした。
        </p>
        <Button variant="outline" size="sm" onClick={() => onReload()}>
          <RefreshCw aria-hidden /> もう一度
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
          固定ルームはまだありません。作るか、ほかの人の固定ルームの URL
          を開くと、ここに出ます。
        </p>
      ) : (
        <div
          role="radiogroup"
          aria-label="読み込む固定ルーム"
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
            "固定ルームを選んでください"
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

function statusOf(option: FixedRoomOption): { text: string; live: boolean } {
  if (!canLoad(option)) {
    return { text: "オーナーだけが読み込めます", live: false };
  }
  switch (option.state) {
    case "live":
      // 「続きから」で始まったばかりの集まりは、まだ誰もいないことがある。
      return {
        text: `${option.members > 0 ? `${option.members}人が視聴中` : "まだ誰もいません"}${option.bookmark ? `：${option.bookmark.title}` : ""}`,
        live: option.members > 0,
      };
    case "idle":
      return {
        text: option.bookmark
          ? `前回：${option.bookmark.title}`
          : "誰もいません",
        live: false,
      };
    case "empty":
      return { text: "何も読み込まれていません", live: false };
  }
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
  const status = statusOf(option);
  const loadable = canLoad(option);
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      disabled={!loadable}
      onClick={onSelect}
      className={cn(
        "flex w-full flex-col gap-0.5 rounded-lg border px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60",
        checked
          ? "border-amber-500/70 bg-amber-500/10"
          : "border-border hover:bg-muted/60",
      )}
    >
      <span className="flex min-w-0 items-center gap-1.5 text-[13px] font-semibold">
        <span className="truncate">{option.name}</span>
        {option.owned && (
          <span className="shrink-0 rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium leading-none text-amber-700 dark:text-amber-300">
            オーナー
          </span>
        )}
        {!loadable && (
          <Lock className="size-3 shrink-0 text-muted-foreground" aria-hidden />
        )}
      </span>
      <span className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
        <span
          aria-hidden
          className={cn(
            "size-1.5 shrink-0 rounded-full",
            status.live ? "bg-emerald-500" : "bg-muted-foreground/60",
          )}
        />
        <span className="truncate">{status.text}</span>
      </span>
    </button>
  );
}

const CREATE_ERRORS: Record<
  Exclude<CreateFixedRoomResult, { ok: true }>["reason"],
  string
> = {
  limit: `固定ルームは ${MAX_OWNED_FIXED_ROOMS} つまで作れます。設定の「固定ルーム」で整理してください。`,
  invalid: `名前は 1〜${FIXED_ROOM_NAME_MAX_LENGTH} 文字で、改行などは使えません。`,
  failed: "作れませんでした。時間をおいてもう一度お試しください。",
};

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
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) {
    return (
      <Button
        variant="ghost"
        size="sm"
        className="w-full text-muted-foreground"
        disabled={full}
        title={full ? CREATE_ERRORS.limit : undefined}
        onClick={() => setOpen(true)}
      >
        <Plus aria-hidden /> 新しい固定ルームを作る
      </Button>
    );
  }

  const submit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    const cleaned = cleanFixedRoomName(name);
    if (cleaned === null) {
      setError(CREATE_ERRORS.invalid);
      return;
    }
    setBusy(true);
    setError(null);
    const result = await create(cleaned);
    setBusy(false);
    if (result.ok) {
      setOpen(false);
      setName("");
      onCreated(result.room);
    } else {
      setError(CREATE_ERRORS[result.reason]);
    }
  };

  return (
    <form
      onSubmit={(event) => void submit(event)}
      className="flex flex-col gap-2 rounded-lg border border-border p-3"
    >
      <label htmlFor={inputId} className="text-xs font-semibold">
        新しい固定ルームの名前
      </label>
      <input
        id={inputId}
        value={name}
        onChange={(event) => setName(event.target.value)}
        onKeyDown={keepKeysInside}
        onKeyUp={keepKeysInside}
        maxLength={FIXED_ROOM_NAME_MAX_LENGTH}
        placeholder="例：金曜アニメ会"
        autoComplete="off"
        className="h-8 rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
      <p className="text-[11px] leading-snug text-muted-foreground">
        名前は共有したリンクのプレビューにも出ます。
      </p>
      {error && (
        <p role="alert" className="text-[11px] text-destructive">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="flex-1"
          onClick={() => {
            setOpen(false);
            setError(null);
          }}
        >
          やめる
        </Button>
        <Button type="submit" size="sm" className="flex-1" disabled={busy}>
          {busy ? <LoaderCircle className="animate-spin" aria-hidden /> : null}
          作る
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
          <Pin className="size-3" aria-hidden /> 読み込む話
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
          やめる
        </Button>
      </div>
    </div>
  );
}
