import type { Metadata } from "next";
import { Suspense } from "react";

import { BgGlow } from "@/components/ui/BgGlow";
import {
  fixedRoomCodeOf,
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
  const fixedCode = fixedRoomCodeOf(link);
  const { title, description } = fixedCode
    ? await fixedRoomWording(fixedCode)
    : await roomWording(link);
  const images = imagePath
    ? {
        images: [
          { url: imagePath, ...OG_SIZE, alt: ROOM_OG_ALT, type: "image/png" },
        ],
      }
    : {};
  return {
    title,
    description,
    robots: { index: false, follow: false },
    openGraph: {
      ...OPEN_GRAPH_BASE,
      title,
      description,
      url: roomLinkPath(link),
      ...images,
    },
    twitter: { card: "summary_large_image", title, description, ...images },
  };
}

type Wording = { title: string; description: string };

/** ふつうのルームのタイトルと説明。作品名を出す。 */
async function roomWording(link: RoomLink): Promise<Wording> {
  const room = await resolveRoomForMetadata(link);
  const name = room?.title.trim() ?? "";
  // コードで開くロビーは、ルームが引けないとサービスが分からない。
  const service = "code" in link ? room?.service : link.service;
  const on = service ? `${LOBBY_SERVICE_NAME[service]}で` : "";
  return name
    ? {
        title: `${name} を一緒に視聴`,
        description: `「${name}」を${on}友だちと同時視聴。リンクを開いてルームに参加しよう。`,
      }
    : {
        title: "ルームに参加して同時視聴",
        description: `${on}友だちと同時視聴。リンクを開いてルームに参加しよう。`,
      };
}

/**
 * 常設ルームのタイトルと説明。常設ルームの名前を出す（作品は替わるので出さない。SNS に残ったカードと
 * 食い違わないように）。名前は誰でも決められる文字なので、画像では描ける字に切る（`roomImageResponse`）。
 */
async function fixedRoomWording(code: string): Promise<Wording> {
  const fixed = await resolveFixedRoomForMetadata(code);
  const name = fixed?.name.trim() ?? "";
  const rest =
    "dアニメストア・DMM TV の動画を、リンクを開いて友だちと同時視聴しよう。";
  return name
    ? {
        title: `「${name}」で一緒に視聴`,
        description: `常設ルーム「${name}」。${rest}`,
      }
    : { title: "常設ルームに参加して同時視聴", description: rest };
}

export function LobbyPage({ link }: { link: RoomLink }): React.JSX.Element {
  const fixedCode = fixedRoomCodeOf(link);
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
        {fixedCode ? (
          <FixedRoomLobby
            code={fixedCode}
            initial={loadFixedRoomOnServer(fixedCode)}
          />
        ) : (
          <LobbyView link={link} />
        )}
      </Suspense>
    </>
  );
}
