import { ImageResponse } from "next/og";

import { RoomOgImage } from "@/components/og/RoomOgImage";
import { resolveRoomTitle } from "@/infrastructure/lobby";
import type { LobbyService } from "@/lib/links";
import { OG_SIZE } from "@/lib/og/card";
import { loadOgCardFonts } from "@/lib/og/fonts";

/** ロビーの `opengraph-image.tsx` の本体。サービスごとの route はこれを `service` 付きで呼ぶ。 */
export async function roomImageResponse(
  params: Promise<{ roomId: string }>,
  service: LobbyService,
): Promise<ImageResponse> {
  const { roomId } = await params;
  // The title is set by whoever opened the room, so it is cut down to what the
  // fonts can draw before rendering.
  const { fonts, title } = await loadOgCardFonts(
    await resolveRoomTitle(roomId, service),
  );

  return new ImageResponse(<RoomOgImage title={title} />, {
    ...OG_SIZE,
    fonts,
  });
}
