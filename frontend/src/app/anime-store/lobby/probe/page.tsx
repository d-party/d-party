import type { Metadata } from "next";

/**
 * 拡張機能が入っているかだけを確かめるためのページ。DMM TV のロビーが隠し iframe で読む。
 *
 * v3.0.0 より前の拡張機能は `/dmm-tv/lobby/*` では何も動かない（manifest の対象外）ので、
 * DMM のロビーからは未インストールと区別がつかない。古い版でも対象の `/anime-store/lobby/*` の
 * 下にこのページを置き、`content-version` がここの `.chrome_extension_field` に書くかどうかで
 * 「入っているが DMM TV に対応していない（更新が要る）」を見分ける。
 *
 * パスは古い版の manifest（`https://d-party.net/anime-store/lobby/*`）に合わせてある。変えない。
 * `[roomId]` より静的なこのルートが優先される。
 */
export const metadata: Metadata = {
  title: "拡張機能の確認",
  robots: { index: false, follow: false },
};

export default function ExtensionProbePage(): React.JSX.Element {
  return (
    // 拡張機能との契約。クラス名を変えない。中身は拡張機能のもの（LobbyView と同じ扱い）。
    <div
      className="chrome_extension_field sr-only"
      aria-hidden
      suppressHydrationWarning
      dangerouslySetInnerHTML={{ __html: "" }}
    />
  );
}
