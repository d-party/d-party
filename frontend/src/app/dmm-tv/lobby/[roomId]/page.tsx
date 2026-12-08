import type { Metadata } from "next";

import { LobbyPage, lobbyMetadata } from "@/components/lobby/lobbyPage";

type Props = { params: Promise<{ roomId: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { roomId } = await params;
  return lobbyMetadata({ roomId, service: "dmm-tv" });
}

/** DMM TV のロビー（id で開く）。タイマー画面はまだ無いので `?timer=true` は扱わない。 */
export default async function DmmTvLobbyPage({
  params,
}: Props): Promise<React.JSX.Element> {
  const { roomId } = await params;
  return <LobbyPage link={{ roomId, service: "dmm-tv" }} />;
}
