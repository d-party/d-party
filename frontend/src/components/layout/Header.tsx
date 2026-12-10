"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { Logo } from "@/components/Logo";
import { CHROME_WEBSTORE_URL } from "@/lib/links";
import { cn } from "@d-party/ui";

import styles from "./Header.module.css";

/**
 * サイトのヘッダー（全ページ共通。`app/layout.tsx` が置く）。デザインの Shell の `.hdr` と同じ形。
 *
 * - いまのページのナビに `aria-current="page"`（白い太字 · 赤い下線）。プライバシーポリシー · ロビー ·
 *   404 には付かない。
 * - 640px 以下で「ホーム」を隠し（ロゴがホーム）、ダウンロードはアイコンだけ（名前は読み上げに残す）。
 *   480px 以下でロゴの文字を隠す。
 * - Tab の最初は「本文へ移動」（`<main id="main">` へ）。
 */
const NAV: { label: string; href: string; className?: string }[] = [
  { label: "ホーム", href: "/", className: styles.home },
  { label: "使い方", href: "/docs" },
  { label: "Q&A", href: "/qa" },
  { label: "統計", href: "/stats" },
  { label: "寄付", href: "/donate" },
];

/** `href` が `pathname` のページ（とその下の章）か。 */
function isCurrent(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function Header(): React.JSX.Element {
  const pathname = usePathname() ?? "";

  return (
    <header className={styles.hdr}>
      <a className={styles.skip} href="#main">
        本文へ移動
      </a>
      <div className={cn("wrap", styles.in)}>
        <Link className={styles.brand} href="/" aria-label="d-party ホーム">
          <Logo width={32} height={32} />
          <span className={styles.brandText}>d-party</span>
        </Link>
        <nav className={styles.nav} aria-label="メイン">
          {NAV.map(({ label, href, className }) => (
            <Link
              key={href}
              className={className}
              href={href}
              aria-current={isCurrent(pathname, href) ? "page" : undefined}
            >
              {label}
            </Link>
          ))}
          <a
            className={styles.dl}
            href={CHROME_WEBSTORE_URL}
            title="Chrome ウェブストア"
            target="_blank"
            rel="noreferrer noopener"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M12 4v11" />
              <path d="m7 10 5 5 5-5" />
              <path d="M5 20h14" />
            </svg>
            <span className={styles.dlText}>ダウンロード</span>
          </a>
        </nav>
      </div>
    </header>
  );
}
