import {
  statsActiveRoomPerDay,
  statsActiveUserPerDay,
  statsHourlyAverageUser,
  statsReactionAllCount,
  statsReactionCount,
  statsRoomAliveCount,
  statsRoomAllCount,
  statsUserAliveCount,
  statsUserAllCount,
  statsWeekdayAverageUser,
} from "@/infrastructure/api/generated/d-party";
import type {
  HourlyAverage,
  PerDayCount,
  ReactionTypeCount,
  WeekdayAverage,
} from "@/infrastructure/api/generated/model";

export type Totals = {
  userAll: number;
  roomAll: number;
  reactionAll: number;
  userAlive: number;
  roomAlive: number;
};

export type Bar = { label: string; value: number };

export type StatsData = {
  totals: Totals;
  userSeries: Bar[];
  roomSeries: Bar[];
  reactions: ReactionTypeCount[];
  hourly: HourlyAverage[];
  weekday: WeekdayAverage[];
};

/**
 * 1 回の取得の上限。サーバーで取るので、backend が応答しないとページの統計の部分が
 * いつまでも届かない。統計 API は backend でキャッシュしているので、ふだんは 1 秒もかからない。
 */
const STATS_TIMEOUT_MS = 10_000;

const toBars = (rows: PerDayCount[]): Bar[] =>
  rows.map((r) => ({ label: String(r.day), value: r.count }));

/** 200 の本体を取り出す。400 や nginx の 502 は例外にしてエラー表示へ倒す。 */
function okData<R extends { status: number; data: unknown }>(
  res: R,
): Extract<R, { status: 200 }>["data"] {
  if (res.status !== 200) {
    throw new Error(`stats API responded with ${res.status}`);
  }
  return res.data;
}

async function fetchStats(days: number): Promise<StatsData> {
  const init = { signal: AbortSignal.timeout(STATS_TIMEOUT_MS) };
  // alive は現在値なので days を渡さない。
  const [
    userAll,
    roomAll,
    reactionAll,
    userAlive,
    roomAlive,
    userPerDay,
    roomPerDay,
    reactionByType,
    hourly,
    weekday,
  ] = await Promise.all([
    statsUserAllCount({ days }, init),
    statsRoomAllCount({ days }, init),
    statsReactionAllCount({ days }, init),
    statsUserAliveCount(init),
    statsRoomAliveCount(init),
    statsActiveUserPerDay({ days }, init),
    statsActiveRoomPerDay({ days }, init),
    statsReactionCount({ days }, init),
    statsHourlyAverageUser({ days }, init),
    statsWeekdayAverageUser({ days }, init),
  ]);
  return {
    totals: {
      userAll: okData(userAll).data.count,
      roomAll: okData(roomAll).data.count,
      reactionAll: okData(reactionAll).data.count,
      userAlive: okData(userAlive).data.count,
      roomAlive: okData(roomAlive).data.count,
    },
    userSeries: toBars(okData(userPerDay).data),
    roomSeries: toBars(okData(roomPerDay).data),
    reactions: okData(reactionByType).data,
    hourly: okData(hourly).data,
    weekday: okData(weekday).data,
  };
}

/**
 * 直近 `days` 日の統計。取れなければ `null`（画面はエラーの文言を出す）。
 *
 * ページ（サーバーコンポーネント）が await せずに呼び、Promise のまま
 * `StatsDashboard` へ渡す。サーバーでは `BACKEND_INTERNAL_ORIGIN` から取る。
 * 拒否された Promise はエラー境界まで飛ぶので、失敗は `null` で返す。
 */
export async function loadStats(days: number): Promise<StatsData | null> {
  try {
    return await fetchStats(days);
  } catch (error) {
    console.error("failed to load stats", error);
    return null;
  }
}
