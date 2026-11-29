import type { ImageResponse } from "next/og";

import { roomImageResponse } from "@/components/og/roomImageResponse";
import { OG_SIZE, ROOM_OG_ALT } from "@/lib/og/card";

export const alt = ROOM_OG_ALT;
export const size = OG_SIZE;
export const contentType = "image/png";

export default function Image({
  params,
}: {
  params: Promise<{ roomId: string }>;
}): Promise<ImageResponse> {
  return roomImageResponse(params, "anime-store");
}
