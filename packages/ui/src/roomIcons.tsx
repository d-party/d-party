/**
 * 常設ルームのアイコン。オーナーがこの中から選び、backend はキー（react-icons の名前）だけを持つ
 * （`FixedRoom.icon`。形だけを確かめ、一覧とは突き合わせない）。拡張機能（選ぶ画面 · 一覧 · 共有パネル）と
 * 公開サイト（ロビー）が同じ一覧で描くので、ここに 1 つだけ置く。
 *
 * - キーを消したり名前を変えたりしない（保存済みの常設ルームが既定の絵になる）。足すのはよい。
 * - 既定（`DEFAULT_ROOM_ICON`）は backend の `models.DEFAULT_FIXED_ROOM_ICON` と同じにする
 *   （`backend/streamer/test_protocol_contract.py` が突き合わせる）。
 * - barrel（`src/index.ts`）には入れない。react-icons を読むのは、アイコンを描く画面だけにする。
 */

import type { IconType } from "react-icons";
import {
  FaBolt,
  FaBookOpen,
  FaBurger,
  FaCakeCandles,
  FaCampground,
  FaCandyCane,
  FaCat,
  FaChildren,
  FaClapperboard,
  FaCloud,
  FaCloudMoon,
  FaCookie,
  FaCouch,
  FaCrown,
  FaDog,
  FaDoorOpen,
  FaDove,
  FaDragon,
  FaFilm,
  FaFire,
  FaFish,
  FaFrog,
  FaFutbol,
  FaGamepad,
  FaGem,
  FaGhost,
  FaGift,
  FaGuitar,
  FaHandshake,
  FaHatWizard,
  FaHeadphones,
  FaHeart,
  FaHouse,
  FaIceCream,
  FaKiwiBird,
  FaLeaf,
  FaLemon,
  FaMasksTheater,
  FaMoon,
  FaMountainSun,
  FaMugHot,
  FaMusic,
  FaOtter,
  FaPalette,
  FaPaw,
  FaPeopleGroup,
  FaPizzaSlice,
  FaPuzzlePiece,
  FaRobot,
  FaRocket,
  FaSchool,
  FaSeedling,
  FaSnowflake,
  FaStar,
  FaSun,
  FaTicket,
  FaTree,
  FaTv,
  FaUmbrella,
  FaUmbrellaBeach,
  FaUserAstronaut,
  FaUserGroup,
  FaUserNinja,
  FaWandMagicSparkles,
} from "react-icons/fa6";

export const DEFAULT_ROOM_ICON = "FaCouch";

/** 選ぶ画面に並べる順。 */
export const ROOM_ICONS: Record<string, IconType> = {
  // 集まる場所
  FaCouch,
  FaTv,
  FaFilm,
  FaClapperboard,
  FaTicket,
  FaMasksTheater,
  FaHouse,
  FaDoorOpen,
  FaSchool,
  FaCampground,
  // 集まり
  FaUserGroup,
  FaPeopleGroup,
  FaChildren,
  FaHandshake,
  FaHeart,
  FaCakeCandles,
  FaGift,
  FaCrown,
  FaStar,
  FaGem,
  // 時間と季節
  FaSun,
  FaMoon,
  FaCloudMoon,
  FaCloud,
  FaUmbrella,
  FaSnowflake,
  FaLeaf,
  FaSeedling,
  FaTree,
  FaMountainSun,
  FaUmbrellaBeach,
  FaFire,
  FaBolt,
  // 物語と趣味
  FaDragon,
  FaGhost,
  FaHatWizard,
  FaWandMagicSparkles,
  FaRobot,
  FaUserAstronaut,
  FaUserNinja,
  FaRocket,
  FaBookOpen,
  FaGamepad,
  FaPuzzlePiece,
  FaMusic,
  FaGuitar,
  FaHeadphones,
  FaPalette,
  FaFutbol,
  // 動物
  FaCat,
  FaDog,
  FaOtter,
  FaFrog,
  FaFish,
  FaKiwiBird,
  FaDove,
  FaPaw,
  // 食べ物
  FaMugHot,
  FaPizzaSlice,
  FaBurger,
  FaIceCream,
  FaCookie,
  FaCandyCane,
  FaLemon,
};

export const ROOM_ICON_KEYS: string[] = Object.keys(ROOM_ICONS);

/**
 * `iconKey` の絵。知らないキー（新しい版で足した絵 · 壊れた値）は既定の絵にする。キーは他人が決めた値なので、
 * 自分のプロパティだけを引く（`constructor` などを部品として描かない）。関数を呼ぶのではなく表を引くので、
 * 描画のたびに部品を作ったことにはならない。
 */
export function RoomIcon({
  iconKey,
  className,
}: {
  iconKey?: string | null;
  className?: string;
}): React.JSX.Element {
  const Icon =
    iconKey && Object.hasOwn(ROOM_ICONS, iconKey)
      ? ROOM_ICONS[iconKey]
      : ROOM_ICONS[DEFAULT_ROOM_ICON];
  return <Icon className={className} aria-hidden />;
}
