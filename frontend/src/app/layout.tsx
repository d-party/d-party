import type { Metadata } from "next";

import { Footer } from "@/components/layout/Footer";
import { Header } from "@/components/layout/Header";
import { SITE_URL } from "@/infrastructure/env";
import { FONT_VARIABLES } from "@/lib/fonts";
import { OPEN_GRAPH_BASE, SITE_DESCRIPTION, SITE_NAME } from "@/lib/metadata";

import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: SITE_NAME,
    template: `%s | ${SITE_NAME}`,
  },
  description: SITE_DESCRIPTION,
  keywords: [
    "d-party",
    "dパーティー",
    "ウォッチパーティー",
    "dアニメストア",
    "DMM TV",
    "同時視聴",
  ],
  authors: [{ name: "U-Not" }],
  icons: {
    icon: [
      { url: "/favicon/favicon-32x32.png", sizes: "32x32", type: "image/png" },
      { url: "/favicon/favicon-16x16.png", sizes: "16x16", type: "image/png" },
    ],
    apple: "/favicon/apple-touch-icon.png",
  },
  // Defaults; pages override them through lib/metadata.ts.
  openGraph: {
    ...OPEN_GRAPH_BASE,
    title: SITE_NAME,
    description: SITE_DESCRIPTION,
    url: "/",
  },
  twitter: {
    card: "summary_large_image",
    title: SITE_NAME,
    description: SITE_DESCRIPTION,
  },
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>): React.JSX.Element {
  return (
    // html は scroll-behavior: smooth。この属性が無いと遷移のたびに滑らかにスクロールする。
    <html lang="ja" data-scroll-behavior="smooth" className={FONT_VARIABLES}>
      {/* relative: ページが置く背景の光（BgGlow）の基準。ページの上端から敷く。 */}
      <body className="relative flex min-h-dvh flex-col">
        <Header />
        {/*
          本文。ヘッダーの「本文へ移動」の行き先。ページは <main> を書かない。
          横のはみ出し（飾りの光や看板）はここで切る。body で切ると viewport へ移り、iOS では画面より広い
          要素があるとページごと横に広がる。clip は sticky（目次など）を壊さない（hidden は壊す）。
        */}
        <main id="main" className="flex-1 overflow-x-clip">
          {children}
        </main>
        <Footer />
      </body>
    </html>
  );
}
