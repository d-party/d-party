import { cn } from "@d-party/ui";

import { DownloadIcon } from "@/components/ui/icons";
import { CHROME_WEBSTORE_URL } from "@/lib/links";

/** 「今すぐインストール」（Chrome ウェブストアを新しいタブで開く主ボタン）。トップの頭と最後の呼びかけ。 */
export function InstallButton({
  className,
}: {
  className?: string;
}): React.JSX.Element {
  return (
    <a
      className={cn("btn", "btn-pri", className)}
      href={CHROME_WEBSTORE_URL}
      title="Chrome ウェブストア"
      target="_blank"
      rel="noreferrer noopener"
    >
      <DownloadIcon />
      今すぐインストール
    </a>
  );
}
