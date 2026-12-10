import Link from "next/link";

import { GITHUB_ORG_URL } from "@/lib/links";

import styles from "./Footer.module.css";

/**
 * サイトのフッター（全ページ共通。`app/layout.tsx` が置く）。デザインの Shell の `.ftr` と同じ形:
 * 1 段目に名前とリンク、2 段目に「© d-party」と「powered by U-Not」（拡張機能のサイドバーと同じ）。
 * いまのページの印（aria-current）は付けない。
 */
const LINKS: { label: string; href: string }[] = [
  { label: "使い方", href: "/docs" },
  { label: "Q&A", href: "/qa" },
  { label: "統計", href: "/stats" },
  { label: "寄付", href: "/donate" },
  { label: "プライバシーポリシー", href: "/privacy" },
];

export function Footer(): React.JSX.Element {
  return (
    <footer className={styles.ftr}>
      <div className="wrap">
        <div className={styles.top}>
          <p className={styles.brand}>d-party</p>
          <nav className={styles.nav} aria-label="フッター">
            {LINKS.map(({ label, href }) => (
              <Link key={href} href={href}>
                {label}
              </Link>
            ))}
            <a
              href={GITHUB_ORG_URL}
              title="GitHub（外部サイト）"
              target="_blank"
              rel="noreferrer noopener"
            >
              GitHub
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M8 16 16 8" />
                <path d="M9 8h7v7" />
              </svg>
            </a>
          </nav>
        </div>
        <div className={styles.bottom}>
          <p className={styles.copy}>© d-party</p>
          <p className={styles.powered}>
            powered by <span>U-Not</span>
          </p>
        </div>
      </div>
    </footer>
  );
}
