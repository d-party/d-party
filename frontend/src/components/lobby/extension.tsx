import type { LobbyService } from "@/lib/links";

/**
 * 拡張機能（`content-version`）とロビーの契約。拡張機能は `.chrome_extension_field` に次を書く。
 *
 * - `data-extension-version`: 拡張機能のバージョン。v3.0.0（DMM TV 対応）から、判定より先に
 *   すぐ書く。古い版は書かない。
 * - テキスト: 判定。`"true"` / `"false"`（backend のバージョン確認）か、設定でそのサービスを
 *   オフにしているときの `"disabled"`（v3.0.0 から）。
 */

/** サービスごとに、対応した拡張機能の最初のバージョン。それより前の版には更新を促す。 */
export const MIN_EXTENSION_VERSION: Partial<Record<LobbyService, string>> = {
  "dmm-tv": "3.0.0",
};

export interface ExtensionFieldState {
  /** 判定のテキスト。まだ書かれていなければ空文字。 */
  verdict: string;
  /** v3.0.0 からの拡張機能が書くバージョン。古い版・未インストールでは undefined。 */
  version: string | undefined;
}

export function readExtensionField(
  field: HTMLElement | null | undefined,
): ExtensionFieldState {
  return {
    verdict: field?.innerText.trim() ?? "",
    version: field?.dataset.extensionVersion,
  };
}

/**
 * 拡張機能が書く要素。クラス名を変えない。display:none だと innerText が使えないので sr-only。
 * 中身は拡張機能のもの。hydrate より先に書かれても React が消さないよう、子を持たない
 * innerHTML として扱わせる。古い版は script が動いた時点で要素を探すので、サーバーで描く所に置く。
 */
export function ExtensionField({
  ref,
}: {
  ref?: React.Ref<HTMLDivElement>;
}): React.JSX.Element {
  return (
    <div
      ref={ref}
      className="chrome_extension_field sr-only"
      aria-hidden
      suppressHydrationWarning
      dangerouslySetInnerHTML={{ __html: "" }}
    />
  );
}
