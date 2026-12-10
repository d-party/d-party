import { cn } from "@d-party/ui";

import { Loop } from "@/components/motion/Loop";
import { Reveal } from "@/components/motion/Reveal";

import styles from "./FinalCta.module.css";
import { InstallButton } from "./InstallButton";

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
        <InstallButton className={styles.btn} />
      </Reveal>
    </section>
  );
}
