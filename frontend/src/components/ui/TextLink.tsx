import Link from "next/link";

/**
 * 文の中のリンク。行き先の形で開き方を決める: サイトの中（`/…`）は `next/link`、ページの中（`#…`）は
 * そのままの a、外のサイト（`http…`）は新しいタブ。色と下線は、置かれた所（`.prose a` など）が決める。
 *
 * ```tsx
 * <TextLink href={GOOGLE_CHROME_URL}>Google Chrome</TextLink>
 * <TextLink href="/privacy">プライバシーポリシー</TextLink>
 * ```
 */
export function TextLink({
  href,
  children,
}: {
  href: string;
  children: React.ReactNode;
}): React.JSX.Element {
  if (href.startsWith("http")) {
    return (
      <a href={href} target="_blank" rel="noreferrer noopener">
        {children}
      </a>
    );
  }
  if (href.startsWith("#")) return <a href={href}>{children}</a>;
  return <Link href={href}>{children}</Link>;
}
