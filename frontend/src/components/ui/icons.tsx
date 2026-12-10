/**
 * サイトの線画のアイコン（インラインの SVG。デザインの見本と同じ形）。lucide-react に無い形と、見本が
 * lucide と違う形で描いているものをここに置く（lucide にある形は lucide-react を使う）。1 か所でしか
 * 使わない形は、使う所で `LineIcon` に `<path>` を入れて描く。
 *
 * - すべて飾りなので `aria-hidden`。名前は置いた所（ボタンの `aria-label` など）が持つ。
 * - 大きさと色は置いた所の CSS が決める（`currentColor`）。線の太さは `strokeWidth`。
 */

type IconProps = { strokeWidth?: number; className?: string };

/** 線画のアイコンの枠（24 × 24 · 丸い線端 · `currentColor` · `aria-hidden`）。線の太さの既定は 2.2。 */
export function LineIcon({
  strokeWidth = 2.2,
  className,
  children,
}: IconProps & { children: React.ReactNode }): React.JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      {children}
    </svg>
  );
}

function Fill({
  className,
  children,
}: {
  className?: string;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      className={className}
    >
      {children}
    </svg>
  );
}

/** ダウンロード（下向きの矢印と台）。 */
export function DownloadIcon(props: IconProps): React.JSX.Element {
  return (
    <LineIcon {...props}>
      <path d="M12 4v11" />
      <path d="m7 10 5 5 5-5" />
      <path d="M5 20h14" />
    </LineIcon>
  );
}

/** 右向きの矢印。 */
export function ArrowIcon(props: IconProps): React.JSX.Element {
  return (
    <LineIcon {...props}>
      <path d="M5 12h14" />
      <path d="m13 6 6 6-6 6" />
    </LineIcon>
  );
}

/** チェック。 */
export function CheckIcon(props: IconProps): React.JSX.Element {
  return (
    <LineIcon strokeWidth={2.4} {...props}>
      <path d="m5 12.5 4.2 4.2L19 7" />
    </LineIcon>
  );
}

/**
 * 同期の印（2 本の回る矢印）の線。`<svg>` の中に置く形（トップの看板のハブ）。ふつうは `SyncIcon`。
 */
export function SyncPaths(): React.JSX.Element {
  return (
    <>
      <path d="M20 11a8 8 0 0 0-14.3-4.9L4 8" />
      <path d="M4 4v4h4" />
      <path d="M4 13a8 8 0 0 0 14.3 4.9L20 16" />
      <path d="M20 20v-4h-4" />
    </>
  );
}

/** 同期（2 本の回る矢印）。トップの機能 · 使い方、ロビーのルームの点。 */
export function SyncIcon(props: IconProps): React.JSX.Element {
  return (
    <LineIcon {...props}>
      <SyncPaths />
    </LineIcon>
  );
}

/** ハート（リアクション）。 */
export function HeartIcon(props: IconProps): React.JSX.Element {
  return (
    <LineIcon {...props}>
      <path d="M12 20s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.1a4.3 4.3 0 0 1 7.5 2.7C19.5 15.4 12 20 12 20Z" />
    </LineIcon>
  );
}

/** ルーム（扉の閉じた部屋）。実績 · 統計の「ルーム作成」「累計ルーム」。 */
export function RoomIcon(props: IconProps): React.JSX.Element {
  return (
    <LineIcon {...props}>
      <path d="M4 21h16" />
      <path d="M6 21V4.5a1.5 1.5 0 0 1 1.5-1.5h9A1.5 1.5 0 0 1 18 4.5V21" />
      <path d="M14.5 12h.01" />
    </LineIcon>
  );
}

/** 入室（枠へ入る矢印）。実績 · 統計の「入室」「累計ユーザー」。 */
export function EnterIcon(props: IconProps): React.JSX.Element {
  return (
    <LineIcon {...props}>
      <path d="M10 4H6.5A1.5 1.5 0 0 0 5 5.5v13A1.5 1.5 0 0 0 6.5 20H10" />
      <path d="M14 8l4 4-4 4" />
      <path d="M18 12H9" />
    </LineIcon>
  );
}

/** 再生（塗りの ▶）。 */
export function PlayIcon({
  className,
}: {
  className?: string;
}): React.JSX.Element {
  return (
    <Fill className={className}>
      <path d="M8 5.2v13.6a.8.8 0 0 0 1.2.7l10.6-6.8a.8.8 0 0 0 0-1.4L9.2 4.5A.8.8 0 0 0 8 5.2Z" />
    </Fill>
  );
}

/** 一時停止（塗りの ⏸）。 */
export function PauseIcon({
  className,
}: {
  className?: string;
}): React.JSX.Element {
  return (
    <Fill className={className}>
      <rect x="6" y="5" width="4" height="14" rx="1" />
      <rect x="14" y="5" width="4" height="14" rx="1" />
    </Fill>
  );
}

/** 人の印（名前の代わり。拡張機能の参加者のアイコンと同じ考え方）。 */
export function PersonIcon(): React.JSX.Element {
  return (
    <Fill>
      <circle cx="12" cy="7.6" r="4.3" />
      <path d="M3.6 20.2c0-4.3 3.8-7.3 8.4-7.3s8.4 3 8.4 7.3a1 1 0 0 1-1 1H4.6a1 1 0 0 1-1-1Z" />
    </Fill>
  );
}
