import {
  Heart,
  LifeBuoy,
  Link as LinkIcon,
  LogOut,
  PanelRight,
  Puzzle,
  RefreshCw,
  SlidersHorizontal,
  SquarePlus,
  type LucideIcon,
} from "lucide-react";

import type { CardColor } from "@/components/ui/Card";

import type { DocSlug } from "./chapters";

/**
 * 章のサムネイル（目次のカード · 章の頭）のアイコンと色。色は `globals.css` の `.c-…`（`--c`）。
 * 章を足すときは `chapters.ts` と一緒にここへ足す（足し忘れは型で落ちる）。
 */
export const CHAPTER_ART: Record<
  DocSlug,
  { icon: LucideIcon; color: CardColor }
> = {
  "getting-started": { icon: Puzzle, color: "missile" },
  "create-room": { icon: SquarePlus, color: "red" },
  invite: { icon: LinkIcon, color: "party" },
  room: { icon: PanelRight, color: "missile" },
  sync: { icon: RefreshCw, color: "red" },
  reactions: { icon: Heart, color: "fw" },
  settings: { icon: SlidersHorizontal, color: "party" },
  leave: { icon: LogOut, color: "cracker" },
  troubleshooting: { icon: LifeBuoy, color: "cracker" },
};

/** 章の番号（「05」）。 */
export function chapterNo(index: number): string {
  return String(index + 1).padStart(2, "0");
}
