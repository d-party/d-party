import {
  statsReactionAllCount,
  statsRoomAllCount,
  statsUserAllCount,
} from "@/infrastructure/api/generated/d-party";
import type {
  ApiMessage,
  CountResult,
} from "@/infrastructure/api/generated/model";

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
const DAYS = 365;

/**
 * 1 回の取得の上限。トップは実績のパネルだけが Suspense で待つので、backend が応答しないときに
 * スケルトンを長く出し続けないよう、`/stats`（10 秒）より短くする。
 */
const TIMEOUT_MS = 5_000;

/** 200 の本体の `count`。400 や nginx の 502 は例外にして `null` へ倒す。 */
function countOf(
  res: { status: 200; data: CountResult } | { status: 400; data: ApiMessage },
): number {
  if (res.status !== 200) {
    throw new Error(`stats API responded with ${res.status}`);
  }
  return res.data.data.count;
}

/**
 * トップの実績（ルーム作成 · 入室 · リアクションの数）。取れなければ `null`（画面は数を「—」にする）。
 *
 * `lib/stats.ts` の `loadStats` は統計のページ用に 10 本の API を取るので、トップでは要る 3 本だけを取る。
 * ページ（サーバーコンポーネント）が await せずに呼び、Promise のまま `HeroStats` へ渡す。
 * 拒否された Promise はエラー境界まで飛ぶので、失敗は `null` で返す。
 */
export async function loadTotals(): Promise<HeroTotals | null> {
  try {
    const init = { signal: AbortSignal.timeout(TIMEOUT_MS) };
    const [rooms, entries, reactions] = await Promise.all([
      statsRoomAllCount({ days: DAYS }, init),
      statsUserAllCount({ days: DAYS }, init),
      statsReactionAllCount({ days: DAYS }, init),
    ]);
    return {
      rooms: countOf(rooms),
      entries: countOf(entries),
      reactions: countOf(reactions),
    };
  } catch (error) {
    console.error("failed to load totals", error);
    return null;
  }
}
