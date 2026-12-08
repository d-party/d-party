import type { NextRequest } from "next/server";

import { roomImageResponse } from "@/components/og/roomImageResponse";

/**
 * コードで開くロビーの OGP 画像（`/room/og-image?code=<code>`）。
 *
 * `opengraph-image.tsx` の規約はクエリを受け取れないので、route として持ち、ページの metadata
 * （`lobbyMetadata`）から URL を指す。
 */
export function GET(request: NextRequest): Promise<Response> {
  return roomImageResponse({
    code: request.nextUrl.searchParams.get("code") ?? "",
  });
}
