import type { Metadata } from "next";

import { StatsDashboard } from "@/components/stats/StatsDashboard";
import { pageMetadata } from "@/lib/metadata";
import { loadStats } from "@/lib/stats";

export const metadata: Metadata = pageMetadata({
  path: "/stats",
  title: "統計",
  description:
    "d-party の利用統計。直近 1 年間のユーザー数・ルーム数・リアクション数の推移と、時間帯・曜日ごとの平均利用者数を公開しています。",
});

const DEFAULT_DAYS = 365;
const MAX_DAYS = 365;

/** `?days=N` を 1〜365 に収める。不正なら 365。 */
function resolveDays(raw: string | string[] | undefined): number {
  const value = Number(Array.isArray(raw) ? raw[0] : raw);
  if (!Number.isFinite(value)) return DEFAULT_DAYS;
  return Math.min(MAX_DAYS, Math.max(1, Math.trunc(value)));
}

export default async function StatsPage({
  searchParams,
}: {
  searchParams: Promise<{ days?: string | string[] }>;
}): Promise<React.JSX.Element> {
  const { days } = await searchParams;
  const period = resolveDays(days);

  return (
    <section className="mx-auto max-w-5xl px-4 py-12">
      <header className="mb-10 text-center">
        <h1 className="text-3xl font-bold tracking-tight">統計情報</h1>
        <p className="mt-2 text-sm text-muted-foreground">直近 1 年間</p>
      </header>

      {/* await しない。ページの枠を先に返し、統計は届いたところで流し込む。 */}
      <StatsDashboard stats={loadStats(period)} />
    </section>
  );
}
