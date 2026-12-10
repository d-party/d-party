import { ArrowUpRight, CircleDot, MessageSquareText } from "lucide-react";
import Link from "next/link";
import { Fragment } from "react";

import { cn } from "@d-party/ui";

import { Reveal } from "@/components/motion/Reveal";
import { FEEDBACK_FORM_URL, GITHUB_ISSUES_URL } from "@/lib/links";

import styles from "./Contact.module.css";

const WAYS = [
  {
    title: "ご意見フォーム",
    href: FEEDBACK_FORM_URL,
    color: "c-missile",
    Icon: MessageSquareText,
  },
  {
    title: "GitHub の Issue",
    href: GITHUB_ISSUES_URL,
    color: "c-party",
    Icon: CircleDot,
  },
] as const;

/** 行き先の表示（`https://` を除く）。折り返すのは `/` の後ろだけで、語の途中では切らない。 */
function UrlText({ href }: { href: string }): React.JSX.Element[] {
  const parts = href.replace(/^https:\/\//, "").split("/");
  return parts.map((part, i) => (
    <Fragment key={i}>
      <span className="nw">
        {part}
        {i < parts.length - 1 && "/"}
      </span>
      <wbr />
    </Fragment>
  ));
}

/**
 * Q&A の終わりの「それでも解決しないとき」。文は利用マニュアルの「困ったときは」の同じ節
 * （`app/docs/troubleshooting/page.tsx`）と揃える。
 */
export function Contact(): React.JSX.Element {
  return (
    <section id="contact" className="wrap sec" aria-labelledby="contact-title">
      <Reveal className="sec-head">
        <p className="kicker">お問い合わせ</p>
        <h2 id="contact-title" className="sec-title">
          それでも解決しないとき
        </h2>
        <p className={cn("sec-lead", styles.lead)}>
          不具合の報告や要望はご意見フォームか GitHub の Issue
          で受け付けています。ブラウザの種類、拡張機能のバージョン（ポップアップの下に表示）、表示されたメッセージを書いていただけると調べやすくなります。
        </p>
      </Reveal>
      <ul className={cn("grid-2", styles.grid)}>
        {WAYS.map(({ title, href, color, Icon }, i) => (
          <Reveal as="li" key={href} delay={i * 0.08}>
            <a
              className={cn("card", color, styles.card)}
              href={href}
              target="_blank"
              rel="noreferrer noopener"
            >
              <span className="card-ico">
                <Icon aria-hidden="true" strokeWidth={1.9} />
              </span>
              <div className={styles.body}>
                <h3 className="card-title">{title}</h3>
                <span className={styles.url}>
                  <UrlText href={href} />
                </span>
              </div>
              <span className={styles.go}>
                <ArrowUpRight aria-hidden="true" strokeWidth={2.2} />
              </span>
            </a>
          </Reveal>
        ))}
      </ul>
      <Reveal as="p" className={styles.more}>
        取得している情報については{" "}
        <Link href="/privacy">プライバシーポリシー</Link> をご覧ください。
      </Reveal>
    </section>
  );
}
