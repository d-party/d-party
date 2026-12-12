import type { Metadata } from "next";
import { connection } from "next/server";

import { Features } from "@/components/landing/Features";
import { FinalCta } from "@/components/landing/FinalCta";
import { Hero } from "@/components/landing/Hero";
import { HowTo } from "@/components/landing/HowTo";
import { BgGlow } from "@/components/ui/BgGlow";
import { loadTotals } from "@/infrastructure/stats";
import { pageMetadata } from "@/lib/metadata";

export const metadata: Metadata = pageMetadata({
  path: "/",
  title: "d-party — dアニメストア・DMM TV で友だちと同時視聴",
  titleIsBranded: true,
  description:
    "dアニメストア・DMM TV の作品を友だちと同時視聴できる、完全無料の Chrome 拡張機能 d-party。再生・一時停止・シークが自動で同期し、リアクションで一緒に盛り上がれます。インストールしてルームのリンクを共有するだけ。",
});

export default async function HomePage(): Promise<React.JSX.Element> {
  // 実績の数はビルド時の値で固めない（ビルドには backend が無い）。表示のたびに描き、取得は
  // `loadTotals` が 5 分キャッシュする。
  await connection();

  return (
    <>
      <BgGlow className="h-[1400px]" />
      {/* await しない。ページの枠を先に返し、実績の数は届いたところで流し込む。 */}
      <Hero totals={loadTotals()} />
      <Features />
      <HowTo />
      <FinalCta />
    </>
  );
}
