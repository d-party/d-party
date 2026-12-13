/** Storybook の常設ルームの見本（架空のデータ。利用マニュアルと同じ作品）。 */
import type { FixedRoomOption } from "@/domain/fixedRooms";

export const SAMPLE_FIXED_ROOMS: FixedRoomOption[] = [
  {
    code: "Kp3xQ9aTm2Lw",
    name: "金曜アニメ会",
    icon: "FaMoon",
    state: "idle",
    members: 0,
    loadByOwnerOnly: false,
    bookmark: {
      title: "星降る町の喫茶店 第2話「雨宿り」",
      service: "anime-store",
    },
    owned: true,
    visitedAt: 3,
  },
  {
    code: "Zr8LmN2qWx5T",
    name: "深夜の映画部",
    icon: "FaFilm",
    state: "live",
    members: 2,
    loadByOwnerOnly: false,
    bookmark: { title: "月面喫茶 第1話", service: "dmm-tv" },
    owned: false,
    visitedAt: 2,
  },
  {
    code: "Hq4VbT7yUe1K",
    name: "家族用",
    icon: "FaHouse",
    state: "empty",
    members: 0,
    loadByOwnerOnly: false,
    bookmark: null,
    owned: true,
    visitedAt: 1,
  },
  {
    code: "Wd2PcR6sJm9A",
    name: "サークルの上映会",
    icon: "FaMasksTheater",
    state: "idle",
    members: 0,
    loadByOwnerOnly: true,
    bookmark: { title: "星降る町の喫茶店 第1話", service: "anime-store" },
    owned: false,
    visitedAt: 0,
  },
];
