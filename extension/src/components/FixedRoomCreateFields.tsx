import { useState } from "react";

import { IconPicker } from "@/components/IconPicker";
import { RoomIconButton } from "@/components/RoomIconTile";
import {
  FIXED_ROOM_CREATE_ERRORS,
  FIXED_ROOM_NAME_MAX_LENGTH,
  type FixedRoomOption,
  type FixedRoomSource,
  cleanFixedRoomName,
} from "@/domain/fixedRooms";
import { cn } from "@d-party/ui";
import { ROOM_ICONS } from "@d-party/ui/room-icons";

/** 常設ルームの名前の入力欄の見た目（作る · 名前を変える）。 */
export const FIXED_ROOM_INPUT_CLASS =
  "h-8 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

const ROOM_ICON_KEYS = Object.keys(ROOM_ICONS);

/** 作るときに初めに付けておくアイコン。一覧からランダムに選ぶ（同じアイコンの常設ルームばかりにならない）。 */
function randomRoomIcon(): string {
  return ROOM_ICON_KEYS[Math.floor(Math.random() * ROOM_ICON_KEYS.length)];
}

/**
 * 常設ルームを作るフォームの状態と送信。並べ方は使う側（設定タブ · サイドバー）が決め、名前の確かめ方 ·
 * 送っている間の重ね押しの防止 · 失敗の文言はここで揃える。
 */
export function useFixedRoomCreateForm(
  create: FixedRoomSource["create"],
  onCreated: (room: FixedRoomOption) => void,
) {
  const [name, setName] = useState("");
  const [icon, setIcon] = useState(randomRoomIcon);
  const [pickingIcon, setPickingIcon] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reset = (): void => {
    setName("");
    setIcon(randomRoomIcon());
    setPickingIcon(false);
    setError(null);
  };

  const submit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    if (busy) return;
    const cleaned = cleanFixedRoomName(name);
    if (cleaned === null) {
      setError(FIXED_ROOM_CREATE_ERRORS.invalid);
      return;
    }
    setBusy(true);
    setError(null);
    const result = await create(cleaned, icon);
    setBusy(false);
    if (result.ok) {
      reset();
      onCreated(result.room);
    } else {
      setError(FIXED_ROOM_CREATE_ERRORS[result.reason]);
    }
  };

  return {
    name,
    setName,
    icon,
    pickingIcon,
    togglePicker: (): void => setPickingIcon((value) => !value),
    /** アイコンを選んだら、一覧を閉じる。 */
    chooseIcon: (key: string): void => {
      setIcon(key);
      setPickingIcon(false);
    },
    busy,
    error,
    /** 名前が空なら送れない。 */
    canSubmit: !busy && name.trim() !== "",
    submit,
    reset,
  };
}

export type FixedRoomCreateForm = ReturnType<typeof useFixedRoomCreateForm>;

/** アイコンを選ぶボタンと名前の入力欄（1 行）。`iconsId` は `FixedRoomIconChoices` と同じ id。 */
export function FixedRoomNameRow({
  form,
  inputId,
  iconsId,
  placeholder,
  className,
  children,
}: {
  form: FixedRoomCreateForm;
  inputId: string;
  iconsId: string;
  placeholder: string;
  className?: string;
  /** 行の右に置くもの（「作る」のボタンなど）。 */
  children?: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className={cn("flex items-center gap-1.5", className)}>
      <RoomIconButton
        iconKey={form.icon}
        open={form.pickingIcon}
        controls={iconsId}
        onClick={form.togglePicker}
      />
      <input
        id={inputId}
        value={form.name}
        onChange={(event) => form.setName(event.target.value)}
        maxLength={FIXED_ROOM_NAME_MAX_LENGTH}
        placeholder={placeholder}
        autoComplete="off"
        className={FIXED_ROOM_INPUT_CLASS}
      />
      {children}
    </div>
  );
}

/** アイコンの一覧（ボタンで開いている間だけ）。 */
export function FixedRoomIconChoices({
  form,
  iconsId,
  className,
}: {
  form: FixedRoomCreateForm;
  iconsId: string;
  className?: string;
}): React.JSX.Element | null {
  if (!form.pickingIcon) return null;
  return (
    <div id={iconsId}>
      <IconPicker
        icons={ROOM_ICONS}
        value={form.icon}
        onChange={form.chooseIcon}
        label="新しい常設ルームのアイコン"
        accent="amber"
        className={className}
      />
    </div>
  );
}

/** フォームの失敗の文言。 */
export function FixedRoomFormError({
  message,
  className,
}: {
  message: string | null;
  className?: string;
}): React.JSX.Element | null {
  if (!message) return null;
  return (
    <p role="alert" className={cn("text-[11px] text-destructive", className)}>
      {message}
    </p>
  );
}
