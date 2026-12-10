/**
 * トップで使う線画のアイコン（インラインの SVG。デザインの Top と同じ形）。すべて飾りなので
 * `aria-hidden`。大きさと色は置いた所の CSS が決める。
 */

type IconProps = { strokeWidth?: number; className?: string };

function Line({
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

/** ダウンロード（下向きの矢印と台）。 */
export function DownloadIcon(props: IconProps): React.JSX.Element {
  return (
    <Line {...props}>
      <path d="M12 4v11" />
      <path d="m7 10 5 5 5-5" />
      <path d="M5 20h14" />
    </Line>
  );
}

/** 右向きの矢印。 */
export function ArrowIcon(props: IconProps): React.JSX.Element {
  return (
    <Line {...props}>
      <path d="M5 12h14" />
      <path d="m13 6 6 6-6 6" />
    </Line>
  );
}

/** チェック。 */
export function CheckIcon(props: IconProps): React.JSX.Element {
  return (
    <Line strokeWidth={2.4} {...props}>
      <path d="m5 12.5 4.2 4.2L19 7" />
    </Line>
  );
}

/** 同期（2 本の回る矢印）。ハブ · 機能の 01 · 使い方の 04。 */
export function SyncIcon(props: IconProps): React.JSX.Element {
  return (
    <Line {...props}>
      <path d="M20 11a8 8 0 0 0-14.3-4.9L4 8" />
      <path d="M4 4v4h4" />
      <path d="M4 13a8 8 0 0 0 14.3 4.9L20 16" />
      <path d="M20 20v-4h-4" />
    </Line>
  );
}

/** ハート（リアクション）。 */
export function HeartIcon(props: IconProps): React.JSX.Element {
  return (
    <Line {...props}>
      <path d="M12 20s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.1a4.3 4.3 0 0 1 7.5 2.7C19.5 15.4 12 20 12 20Z" />
    </Line>
  );
}

/** 塗りの再生（▶）。 */
export function PlayIcon({
  className,
}: {
  className?: string;
}): React.JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      className={className}
    >
      <path d="M8 5.2v13.6a.8.8 0 0 0 1.2.7l10.6-6.8a.8.8 0 0 0 0-1.4L9.2 4.5A.8.8 0 0 0 8 5.2Z" />
    </svg>
  );
}

/** 塗りの一時停止（⏸）。 */
export function PauseIcon({
  className,
}: {
  className?: string;
}): React.JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      className={className}
    >
      <rect x="6" y="5" width="4" height="14" rx="1" />
      <rect x="14" y="5" width="4" height="14" rx="1" />
    </svg>
  );
}

/** 人の印（名前の代わり。拡張機能の参加者のアイコンと同じ考え方）。 */
export function PersonIcon(): React.JSX.Element {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <circle cx="12" cy="7.6" r="4.3" />
      <path d="M3.6 20.2c0-4.3 3.8-7.3 8.4-7.3s8.4 3 8.4 7.3a1 1 0 0 1-1 1H4.6a1 1 0 0 1-1-1Z" />
    </svg>
  );
}
