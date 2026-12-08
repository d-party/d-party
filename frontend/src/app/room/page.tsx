import type { Metadata } from "next";

import { LobbyPage, lobbyMetadata } from "@/components/lobby/lobbyPage";
import { roomOgImagePath } from "@/lib/links";

type Props = { searchParams: Promise<{ code?: string | string[] }> };

/** `?code=` が 1 つだけ付いていればその値。無い · 重なっているときは空文字（ルームは見つからない）。 */
async function codeOf({ searchParams }: Props): Promise<string> {
  const { code } = await searchParams;
  return typeof code === "string" ? code : "";
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const code = await codeOf(props);
  return lobbyMetadata({ code }, roomOgImagePath(code));
}

/**
 * コードで開くロビー（`/room?code=<code>`）。共有 URL の行き先。
 *
 * サービスはルームから分かるので、パスには持たない。この URL に対応する前の版の拡張機能は
 * ここでは動かない（manifest の対象外）ので、`LobbyView` が id で開くロビーへ移して確かめる。
 */
export default async function RoomLobbyPage(
  props: Props,
): Promise<React.JSX.Element> {
  return <LobbyPage link={{ code: await codeOf(props) }} />;
}
