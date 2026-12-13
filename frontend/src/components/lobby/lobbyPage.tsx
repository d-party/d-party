import type { Metadata } from "next";
import { Suspense } from "react";

import { BgGlow } from "@/components/ui/BgGlow";
import {
  isFixedRoomCode,
  loadFixedRoomOnServer,
  resolveFixedRoomForMetadata,
  resolveRoomForMetadata,
} from "@/infrastructure/lobby";
import { LOBBY_SERVICE_NAME, type RoomLink, roomLinkPath } from "@/lib/links";
import { OPEN_GRAPH_BASE } from "@/lib/metadata";
import { OG_SIZE, ROOM_OG_ALT } from "@/lib/og/card";

import { FixedRoomLobby } from "./FixedRoomLobby";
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
  if ("code" in link && isFixedRoomCode(link.code)) {
    return fixedRoomMetadata(link.code, images || undefined);
  }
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

type OgImages = { url: string; alt: string; type: string }[];

/**
 * 常設ルームのロビーのタイトル · 説明 · OGP。常設ルームの名前を出す（作品は替わるので出さない。SNS に
 * 残ったカードと食い違わないように）。名前は誰でも決められる文字なので、画像では描ける字に切る
 * （`roomImageResponse`）。
 */
async function fixedRoomMetadata(
  code: string,
  images: OgImages | undefined,
): Promise<Metadata> {
  const fixed = await resolveFixedRoomForMetadata(code);
  const name = fixed?.name.trim() ?? "";
  const pageTitle = name
    ? `「${name}」で一緒に視聴`
    : "常設ルームに参加して同時視聴";
  const description = name
    ? `常設ルーム「${name}」。dアニメストア・DMM TV の動画を、リンクを開いて友だちと同時視聴しよう。`
    : "dアニメストア・DMM TV の動画を、リンクを開いて友だちと同時視聴しよう。";
  return {
    title: pageTitle,
    description,
    robots: { index: false, follow: false },
    openGraph: {
      ...OPEN_GRAPH_BASE,
      title: pageTitle,
      description,
      url: roomLinkPath({ code }),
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
        {"code" in link && isFixedRoomCode(link.code) ? (
          <FixedRoomLobby
            code={link.code}
            initial={loadFixedRoomOnServer(link.code)}
          />
        ) : (
          <LobbyView link={link} />
        )}
      </Suspense>
    </>
  );
}
