import { Suspense } from "react";
import type { Metadata } from "next";

import { ExtensionField } from "@/components/lobby/extension";
import { LegacyProbeView } from "@/components/lobby/LegacyProbeView";
import { LobbyNotice, LobbyStage } from "@/components/lobby/LobbyNotice";
import { BgGlow } from "@/components/ui/BgGlow";

/**
 * 古い版の拡張機能を見分ける確認ページ（`?service=dmm-tv&room=<room_id>`）。
 *
 * v3.0.0 より前の拡張機能は `/dmm-tv/lobby/*` では動かない（manifest の対象外）ので、DMM TV の
 * ロビーからは未インストールと区別がつかない。古い版の manifest も対象にしているこのパスへ移り、
 * `content-version` がここに書くかどうかで見分ける（`LegacyProbeView`）。
 *
 * パスは古い版の manifest（`https://d-party.net/anime-store/lobby/*`）に合わせてある。変えない。
 * 古い版は script が動いた時点で一度だけ要素を探すので、`.chrome_extension_field` はサーバーで
 * 描く（Suspense の外）。`[roomId]` より静的なこのルートが優先される。
 */
export const metadata: Metadata = {
  title: "拡張機能の確認",
  robots: { index: false, follow: false },
};

export default function LegacyProbePage(): React.JSX.Element {
  return (
    <>
      <BgGlow />
      <LobbyStage>
        <ExtensionField />
        {/* LegacyProbeView が useSearchParams を使うので Suspense が要る。 */}
        <Suspense fallback={<LobbyNotice state="checking" />}>
          <LegacyProbeView />
        </Suspense>
      </LobbyStage>
    </>
  );
}
