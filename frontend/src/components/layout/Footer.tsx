import Link from "next/link";

import { LineIcon } from "@/components/ui/icons";
import { APP_VERSION } from "@/infrastructure/env";
import { GITHUB_ORG_URL, GITHUB_RELEASES_URL } from "@/lib/links";

import styles from "./Footer.module.css";

/**
 * サイトのフッター（全ページ共通。`app/layout.tsx` が置く）。デザインの Shell の `.ftr` と同じ形:
 * 1 段目に名前とリンク、2 段目に「© 年 d-party · 版」と「powered by U-Not」（拡張機能のサイドバーと同じ）。
 * 版はデプロイしている版で、その GitHub Release へのリンク（`next.config.ts` がビルド時に埋め込む）。
 * いまのページの印（aria-current）は付けない。
 */
const LINKS: { label: string; href: string }[] = [
  { label: "使い方", href: "/docs" },
  { label: "Q&A", href: "/qa" },
  { label: "統計", href: "/stats" },
  { label: "寄付", href: "/donate" },
  { label: "プライバシーポリシー", href: "/privacy" },
];

/** 外部サイトへのリンク（新しいタブで開く。右上への矢印を付ける）。 */
const EXTERNAL_LINKS: { label: string; href: string }[] = [
  { label: "リリースノート", href: GITHUB_RELEASES_URL },
  { label: "GitHub", href: GITHUB_ORG_URL },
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
            {EXTERNAL_LINKS.map(({ label, href }) => (
              <a
                key={href}
                href={href}
                title={`${label}（外部サイト）`}
                target="_blank"
                rel="noreferrer noopener"
              >
                {label}
                <LineIcon>
                  <path d="M8 16 16 8" />
                  <path d="M9 8h7v7" />
                </LineIcon>
              </a>
            ))}
          </nav>
        </div>
        <div className={styles.bottom}>
          <p className={styles.copy}>
            {/* oxlint-disable-next-line react/purity -- サーバーコンポーネント。年は描くときに 1 回読むだけで、ブラウザで描き直さない */}
            © {new Date().getFullYear()} d-party
            {APP_VERSION && (
              <>
                {" · "}
                <a
                  className={styles.ver}
                  href={`${GITHUB_RELEASES_URL}/tag/v${APP_VERSION}`}
                  title={`v${APP_VERSION} のリリースノート（外部サイト）`}
                  target="_blank"
                  rel="noreferrer noopener"
                >
                  v{APP_VERSION}
                </a>
              </>
            )}
          </p>
          <p className={styles.powered}>
            powered by <span>U-Not</span>
          </p>
        </div>
      </div>
    </footer>
  );
}
