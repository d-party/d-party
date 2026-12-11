import type { Metadata } from "next";
import { Suspense } from "react";

import { BgGlow } from "@/components/ui/BgGlow";
import { resolveRoomForMetadata } from "@/infrastructure/lobby";
import { LOBBY_SERVICE_NAME, type RoomLink, roomLinkPath } from "@/lib/links";
import { OPEN_GRAPH_BASE } from "@/lib/metadata";
import { OG_SIZE, ROOM_OG_ALT } from "@/lib/og/card";

import { LobbyNotice, LobbyStage } from "./LobbyNotice";
import { LobbyView } from "./LobbyView";

/**
 * ロビーのページ（コードで開く `app/room/page.tsx` と、id で開く
 * `app/<service>/lobby/[roomId]/page.tsx`）の中身。ページは開き方（`link`）だけを渡す。
 */

/**
 * ルームの作品名を引いて、ページのタイトル・説明・OGP を組む。ルーム URL は短命なので検索に載せない。
 *
 * `imagePath` は OGP 画像（PNG）の URL。id で開くロビーは隣の `opengraph-image.tsx` が自動で
 * 付くので渡さない。
 */
export async function lobbyMetadata(
  link: RoomLink,
  imagePath?: string,
): Promise<Metadata> {
  const images = imagePath && [
    { url: imagePath, ...OG_SIZE, alt: ROOM_OG_ALT, type: "image/png" },
  ];
  const room = await resolveRoomForMetadata(link);
  const title = room?.title.trim() ?? "";
  // コードで開くロビーは、ルームが引けないとサービスが分からない。
  const service = "code" in link ? room?.service : link.service;
  const on = service ? `${LOBBY_SERVICE_NAME[service]}で` : "";

  const pageTitle = title
    ? `${title} を一緒に視聴`
    : "ルームに参加して同時視聴";
  const description = title
    ? `「${title}」を${on}友だちと同時視聴。リンクを開いてルームに参加しよう。`
    : `${on}友だちと同時視聴。リンクを開いてルームに参加しよう。`;

  return {
    title: pageTitle,
    description,
    robots: { index: false, follow: false },
    openGraph: {
      ...OPEN_GRAPH_BASE,
      title: pageTitle,
      description,
      url: roomLinkPath(link),
      ...(images ? { images } : {}),
    },
    twitter: {
      card: "summary_large_image",
      title: pageTitle,
      description,
      ...(images ? { images } : {}),
    },
  };
}

export function LobbyPage({ link }: { link: RoomLink }): React.JSX.Element {
  return (
    <>
      <BgGlow />
      {/* LobbyView が useSearchParams を使うので Suspense が要る。 */}
      <Suspense
        fallback={
          <LobbyStage>
            <LobbyNotice state="checking" />
          </LobbyStage>
        }
      >
        <LobbyView link={link} />
      </Suspense>
    </>
  );
}
