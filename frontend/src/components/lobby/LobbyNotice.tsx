import Image from "next/image";

const ACTION =
  "inline-flex items-center justify-center gap-2 rounded-md px-5 py-2.5 text-sm font-semibold transition-colors";
export const PRIMARY_ACTION = `${ACTION} bg-primary text-primary-foreground hover:bg-primary/90`;
export const SECONDARY_ACTION = `${ACTION} border border-border hover:bg-muted`;

/** ロビーの「進めない」ときの画面（見つからない・拡張機能が要る・無効にしている）。 */
export function LobbyNotice({
  title,
  children,
  actions,
}: {
  title: string;
  /** 説明。 */
  children: React.ReactNode;
  /** ボタンやリンク。 */
  actions?: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className="flex flex-col items-center gap-5">
      <Image src="/img/lobby/hand.svg" alt="" width={125} height={125} />
      <div className="flex max-w-xl flex-col gap-1.5">
        <p className="text-lg font-medium">{title}</p>
        <div className="text-muted-foreground">{children}</div>
      </div>
      {actions && (
        <div className="flex flex-col gap-3 sm:flex-row">{actions}</div>
      )}
    </div>
  );
}

export function LobbySpinner(): React.JSX.Element {
  return (
    <span
      className="size-12 animate-spin rounded-full border-4 border-muted border-t-primary"
      role="status"
      aria-label="読み込み中"
    />
  );
}
