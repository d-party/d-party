import {
  statsActiveRoomPerDay,
  statsActiveUserPerDay,
  statsEffectCount,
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
  EffectTypeCount,
  HourlyAverage,
  PerDayCount,
  ReactionTypeCount,
  WeekdayAverage,
} from "@/infrastructure/api/generated/model";

// 画面はグラフの行の形をここから受け取る（生成物を直接 import しない）。
export type {
  EffectTypeCount,
  HourlyAverage,
  ReactionTypeCount,
  WeekdayAverage,
};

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
  /** 取れなかったら `null`（そのカードだけ「データがありません」にし、ほかは出す）。 */
  effects: EffectTypeCount[] | null;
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
    effectByType,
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
    // 後から足した API。backend の入れ替えの途中（古い Pod は持たない · 集計のテーブルがまだ無い）に
    // 失敗しても、ページ全体をエラーにしない。
    statsEffectCount({ days }, init)
      .then((res) => (res.status === 200 ? res.data.data : null))
      .catch(() => null),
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
    effects: effectByType,
    hourly: okData(hourly).data,
    weekday: okData(weekday).data,
  };
}

/**
 * 直近 `days` 日の統計（統計のページ）。取れなければ `null`（画面はエラーの文言を出す）。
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

/** トップの実績のうち、統計 API から取る 3 つ（直近 365 日。API の上限）。 */
export type HeroTotals = {
  /** ルーム作成数。 */
  rooms: number;
  /** 入室数（同じ人が入り直すと 2 と数える）。 */
  entries: number;
  /** リアクション数。 */
  reactions: number;
};

/** API が数える期間の上限（日）。 */
const TOTALS_DAYS = 365;

/**
 * トップの 1 回の取得の上限。トップは実績のパネルだけが Suspense で待つので、backend が応答しないときに
 * スケルトンを長く出し続けないよう、統計のページ（10 秒）より短くする。
 */
const TOTALS_TIMEOUT_MS = 5_000;

/**
 * トップの実績を取り直す間隔（秒）。トップは表示のたびに描くので、そのたびに backend を叩かないよう、
 * 取れた応答（200）を Next のデータキャッシュに置く。backend の統計のキャッシュ
 * （`STATS_CACHE_SECONDS`。既定 300 秒）と同じ長さ。
 */
const TOTALS_REVALIDATE_SECONDS = 300;

/**
 * トップの実績（ルーム作成 · 入室 · リアクションの数）。取れなければ `null`（画面は数を「—」にする）。
 *
 * 統計のページの `loadStats` は 10 本の API を取るので、トップでは要る 3 本だけを取る。
 * ページ（サーバーコンポーネント）が await せずに呼び、Promise のまま `HeroStats` へ渡す。
 */
export async function loadTotals(): Promise<HeroTotals | null> {
  try {
    const init = {
      signal: AbortSignal.timeout(TOTALS_TIMEOUT_MS),
      next: { revalidate: TOTALS_REVALIDATE_SECONDS },
    };
    const days = TOTALS_DAYS;
    const [rooms, entries, reactions] = await Promise.all([
      statsRoomAllCount({ days }, init),
      statsUserAllCount({ days }, init),
      statsReactionAllCount({ days }, init),
    ]);
    return {
      rooms: okData(rooms).data.count,
      entries: okData(entries).data.count,
      reactions: okData(reactions).data.count,
    };
  } catch (error) {
    console.error("failed to load totals", error);
    return null;
  }
}
