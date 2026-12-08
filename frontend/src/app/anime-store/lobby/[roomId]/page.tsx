import type { Metadata } from "next";

import { LobbyPage, lobbyMetadata } from "@/components/lobby/lobbyPage";

type Props = { params: Promise<{ roomId: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { roomId } = await params;
  return lobbyMetadata({ roomId, service: "anime-store" });
}

/** dアニメストアのロビー（id で開く）。タイマー画面（`?timer=true`）も持つ。 */
export default async function AnimeStoreLobbyPage({
  params,
}: Props): Promise<React.JSX.Element> {
  const { roomId } = await params;
  return <LobbyPage link={{ roomId, service: "anime-store" }} />;
}
