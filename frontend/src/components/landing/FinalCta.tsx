import { cn } from "@d-party/ui";

import { Reveal } from "@/components/motion/Reveal";
import { CHROME_WEBSTORE_URL } from "@/lib/links";

import { DownloadIcon } from "./icons";
import { Loop } from "./Loop";
import styles from "./FinalCta.module.css";

/**
 * 最後の呼びかけ。上の 3 つの点は人の印（名前は出さない）で、真ん中から両側へ操作が配られる
 * （5 秒ごと。無限の動き 1 つ分）。
 */
export function FinalCta(): React.JSX.Element {
  return (
    <section
      id="download"
      className={cn("wrap", styles.cta)}
      aria-labelledby="cta-title"
    >
      <Reveal className={styles.card}>
        <Loop className={styles.ppl}>
          <span className={cn(styles.dot, styles.side, "c-missile")} />
          <span className={cn(styles.wire, styles.wireL)}>
            <i />
          </span>
          <span className={cn(styles.dot, "c-party")} />
          <span className={styles.wire}>
            <i />
          </span>
          <span className={cn(styles.dot, styles.side, "c-cracker")} />
        </Loop>
        <h2 id="cta-title" className={styles.title}>
          さあ、みんなでアニメを観よう
        </h2>
        <p className={styles.text}>
          完全無料・広告なし。<span className="nw">dアニメストア</span>・
          <span className="nw">DMM TV</span> の作品を、離れた友達と同時視聴。
        </p>
        <a
          className={cn("btn", "btn-pri", styles.btn)}
          href={CHROME_WEBSTORE_URL}
          title="Chrome ウェブストア"
          target="_blank"
          rel="noreferrer noopener"
        >
          <DownloadIcon />
          今すぐインストール
        </a>
      </Reveal>
    </section>
  );
}
