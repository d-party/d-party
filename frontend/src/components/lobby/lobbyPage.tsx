import type { Metadata } from "next";
import { Suspense } from "react";

import { resolveRoomTitle } from "@/infrastructure/lobby";
import { LOBBY_SERVICE_NAME, type LobbyService, lobbyPath } from "@/lib/links";
import { OPEN_GRAPH_BASE } from "@/lib/metadata";

import { LobbySpinner, LobbyView } from "./LobbyView";

/**
 * ロビーのページ（`app/<service>/lobby/[roomId]/page.tsx`）の中身。サービスごとのページは
 * `service` と、タイマー画面を持つかだけを渡す。
 */

/** ルームの作品名を引いて、ページのタイトル・説明・OGP を組む。ルーム URL は短命なので検索に載せない。 */
export async function lobbyMetadata(
  roomId: string,
  service: LobbyService,
): Promise<Metadata> {
  const title = await resolveRoomTitle(roomId, service);
  const serviceName = LOBBY_SERVICE_NAME[service];

  const pageTitle = title
    ? `${title} を一緒に視聴`
    : "ルームに参加して同時視聴";
  const description = title
    ? `「${title}」を${serviceName}で友だちと同時視聴。リンクを開いてルームに参加しよう。`
    : `${serviceName}で友だちと同時視聴。リンクを開いてルームに参加しよう。`;

  return {
    title: pageTitle,
    description,
    robots: { index: false, follow: false },
    openGraph: {
      ...OPEN_GRAPH_BASE,
      title: pageTitle,
      description,
      url: lobbyPath(roomId, service),
    },
    twitter: {
      card: "summary_large_image",
      title: pageTitle,
      description,
    },
  };
}

export function LobbyPage({
  roomId,
  service,
  timer,
}: {
  roomId: string;
  service: LobbyService;
  /** タイマー画面（`?timer=true`）を持つか。 */
  timer: boolean;
}): React.JSX.Element {
  return (
    // LobbyView が useSearchParams を使うので Suspense が要る。
    <Suspense
      fallback={
        <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4 px-4 text-center">
          <LobbySpinner />
        </div>
      }
    >
      <LobbyView roomId={roomId} service={service} timer={timer} />
    </Suspense>
  );
}
