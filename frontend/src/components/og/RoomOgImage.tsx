import { OgCard } from "@/components/og/OgCard";

export interface RoomOgImageProps {
  /** As sent by the extension, e.g. `"作品名 - 第1話 - サブタイトル"`. May be empty. */
  title: string;
  /**
   * 固定ルームの名前（固定ルームの共有 URL のとき）。あれば作品ではなく名前を出す（作品は替わるので）。
   * 空なら名前の無い固定ルームとして出す。
   */
  fixedRoomName?: string;
}

function splitTitle(title: string): { work: string; sub: string } {
  const parts = title
    .split(" - ")
    .map((p) => p.trim())
    .filter(Boolean);
  return { work: parts[0] ?? "", sub: parts.slice(1).join("　") };
}

/** OG card of a room: the title of the work being watched. */
export function RoomOgImage({
  title,
  fixedRoomName,
}: RoomOgImageProps): React.JSX.Element {
  if (fixedRoomName !== undefined) {
    const named = fixedRoomName.length > 0;
    return (
      <OgCard
        eyebrow="固定ルームで一緒に視聴"
        headline={named ? fixedRoomName : "いつもの部屋で、同じ瞬間を。"}
        sub="いつも同じリンクで集まれるルーム"
        headlineSize={named ? 76 : 64}
      />
    );
  }
  const { work, sub } = splitTitle(title);
  const hasTitle = work.length > 0;

  return (
    <OgCard
      eyebrow={
        hasTitle ? "この作品を一緒に視聴中" : "dアニメストア・DMM TV で同時視聴"
      }
      headline={hasTitle ? work : "友だちと、同じ瞬間を。"}
      sub={sub}
      headlineSize={hasTitle ? 76 : 64}
    />
  );
}
