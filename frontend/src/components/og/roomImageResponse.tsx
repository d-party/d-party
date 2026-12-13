import { ImageResponse } from "next/og";

import { RoomOgImage } from "@/components/og/RoomOgImage";
import {
  fixedRoomCodeOf,
  resolveFixedRoomForMetadata,
  resolveRoomForMetadata,
} from "@/infrastructure/lobby";
import type { RoomLink } from "@/lib/links";
import { OG_SIZE } from "@/lib/og/card";
import { loadOgCardFonts } from "@/lib/og/fonts";

/**
 * ロビーの OGP 画像の本体。id で開くロビーの `opengraph-image.tsx` と、コードで開くロビーの
 * `/room/og-image` が `link` 付きで呼ぶ。
 */
export async function roomImageResponse(
  link: RoomLink,
): Promise<ImageResponse> {
  const fixedCode = fixedRoomCodeOf(link);
  if (fixedCode) {
    const fixed = await resolveFixedRoomForMetadata(fixedCode);
    // 名前は常設ルームのオーナーが決めるので、描ける字に切ってから描く。
    const { fonts, title } = await loadOgCardFonts(fixed?.name.trim() ?? "");
    return new ImageResponse(<RoomOgImage title="" fixedRoomName={title} />, {
      ...OG_SIZE,
      fonts,
    });
  }
  const room = await resolveRoomForMetadata(link);
  // The title is set by whoever opened the room, so it is cut down to what the
  // fonts can draw before rendering.
  const { fonts, title } = await loadOgCardFonts(room?.title.trim() ?? "");

  return new ImageResponse(<RoomOgImage title={title} />, {
    ...OG_SIZE,
    fonts,
  });
}
