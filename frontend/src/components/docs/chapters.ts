import {
  Heart,
  LifeBuoy,
  Link as LinkIcon,
  LogOut,
  PanelRight,
  Puzzle,
  RefreshCw,
  SlidersHorizontal,
  Sofa,
  SquarePlus,
  type LucideIcon,
} from "lucide-react";

import type { CardColor } from "@/components/ui/Card";
import { pad2 } from "@/lib/format";

/** 利用マニュアル（/docs）の章。並びがそのまま目次と「前へ / 次へ」の順になる。 */
type DocChapter = {
  slug: string;
  title: string;
  /** `title` を文節に区切ったもの（見出しを語の途中で折らない。`components/ui/phrases.tsx`）。 */
  titlePhrases: readonly string[];
  /** 目次カードとメタデータの説明。 */
  description: string;
  /** 章のサムネイル（目次のカード · 章の頭）のアイコン。 */
  icon: LucideIcon;
  /** サムネイルの色（`globals.css` の `.c-…` · `--c`）。 */
  color: CardColor;
};

/** 題を文節に区切って書く（`title` は区切りをつないだもの）。 */
function titled(
  ...parts: string[]
): Pick<DocChapter, "title" | "titlePhrases"> {
  return { title: parts.join(""), titlePhrases: parts };
}

export const DOC_CHAPTERS = [
  {
    slug: "getting-started",
    ...titled("はじめる", "準備"),
    description:
      "対応ブラウザ、dアニメストア・DMM TV の契約、拡張機能のインストール、表示名とアイコンの設定まで。",
    icon: Puzzle,
    color: "missile",
  },
  {
    slug: "create-room",
    ...titled("ルームを", "作る"),
    description:
      "dアニメストア・DMM TV の作品ページのボタンからパーティールームを作成する手順と、作成前に選べる詳細設定。",
    icon: SquarePlus,
    color: "red",
  },
  {
    slug: "invite",
    ...titled("招待と", "参加"),
    description:
      "招待リンクの共有、リンクから参加したときの流れ、拡張機能がない人向けのタイマー画面。",
    icon: LinkIcon,
    color: "party",
  },
  {
    slug: "room",
    ...titled("ルームの", "画面"),
    description:
      "サイドバーの接続状態・参加人数・運営からのお知らせ・各タブ（シェア / 履歴 / 参加者 / 操作）と通知の見方。",
    icon: PanelRight,
    color: "missile",
  },
  {
    slug: "sync",
    ...titled("再生の", "同期"),
    description:
      "どの操作が全員に同期されるか、ずれを自動で直すしくみ、ホスト権限、一方通行モード。",
    icon: RefreshCw,
    color: "red",
  },
  {
    slug: "reactions",
    ...titled("リアクション"),
    description:
      "動画の上にリアクションを飛ばす方法、エクストラリアクションの追加、3 種類の表示方法、画面全体に出るエフェクト。",
    icon: Heart,
    color: "fw",
  },
  {
    slug: "settings",
    ...titled("拡張機能の", "設定"),
    description:
      "ツールバーのポップアップと、別タブで開く設定タブで変えられる設定（ユーザー・同時視聴・ユーティリティ・実績）。",
    icon: SlidersHorizontal,
    color: "party",
  },
  {
    slug: "leave",
    ...titled("退室と", "ルームの", "終了"),
    description:
      "ルームからの退室、オーナーによるルームの削除、ルームが自動的に閉じられる条件。",
    icon: LogOut,
    color: "cracker",
  },
  {
    slug: "fixed-room",
    ...titled("常設ルーム"),
    description:
      "いつも同じ URL で集まれる常設ルームの作り方、作品の読み込み、続きから見る、オーナーの管理。",
    icon: Sofa,
    color: "cracker",
  },
  {
    slug: "troubleshooting",
    ...titled("困ったときは"),
    description:
      "サイドバーが出ない、参加できない、再生がずれるなど、よくあるトラブルと対処。",
    icon: LifeBuoy,
    color: "cracker",
  },
] as const satisfies readonly DocChapter[];

export type DocSlug = (typeof DOC_CHAPTERS)[number]["slug"];

export const DOCS_PATH = "/docs";

export function docPath(slug: DocSlug): string {
  return `${DOCS_PATH}/${slug}`;
}

/** 章の番号（「05」）。`index` は `DOC_CHAPTERS` の中の位置。 */
export function chapterNo(index: number): string {
  return pad2(index + 1);
}

export function findChapter(slug: DocSlug): DocChapter & { index: number } {
  const index = DOC_CHAPTERS.findIndex((chapter) => chapter.slug === slug);
  return { ...DOC_CHAPTERS[index], index };
}
