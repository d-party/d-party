"use client";

import { cn } from "@d-party/ui";

import { countUp } from "@/components/motion/countUp";
import { Reveal } from "@/components/motion/Reveal";
import type { ReactionTypeCount } from "@/infrastructure/api/generated/model";
import { notoColorEmoji } from "@/lib/emojiFont";
import { formatCount } from "@/lib/format";

import { runOnView } from "./runOnView";
import styles from "./Stats.module.css";

/**
 * backend の `reaction_type` ごとの絵文字と名前。絵柄は拡張機能が動画の上にポップアップで出すのと
 * 同じ Noto の絵文字。名前は横に書かず、`aria-label` と `title` に入れる。
 */
const REACTION_META: Record<string, { emoji: string; label: string }> = {
  middle_finger: { emoji: "🖕", label: "ブーイング" },
  favorite: { emoji: "❤️", label: "お気に入り" },
  cry: { emoji: "😭", label: "涙" },
  smile: { emoji: "😁", label: "笑顔" },
  thumbs_up: { emoji: "👍", label: "いいね" },
};

const PLACEHOLDER_ROWS = 5;

/** リアクション種別ごとの累計（多い順。見えたら棒が上から順に伸び、数字を数え上げる）。 */
export function Reactions({
  reactions,
}: {
  /** 読み込み中は undefined。 */
  reactions: ReactionTypeCount[] | undefined;
}): React.JSX.Element {
  const sorted = reactions
    ? [...reactions].sort((a, b) => b.count - a.count)
    : undefined;
  const max = Math.max(1, ...(sorted ?? []).map((r) => r.count));

  const card = (
    <section
      ref={sorted ? runOnView : undefined}
      className={cn("card c-red", styles.chart)}
      aria-labelledby="t-rx"
    >
      <h2 id="t-rx" className={styles.chartTitle}>
        リアクション種別ごとの累計
      </h2>
      {sorted === undefined ? (
        <ul className={styles.rxList} aria-hidden="true">
          {Array.from({ length: PLACEHOLDER_ROWS }, (_, i) => (
            <li key={i} className={styles.rx}>
              <span className={styles.rxIco}>
                <span className={cn(styles.ph, styles.phIco)} />
              </span>
              <span className={styles.rxTrack} />
              <span className={cn(styles.ph, styles.phRx)} />
            </li>
          ))}
        </ul>
      ) : sorted.length === 0 ? (
        <p className={styles.empty}>データがありません。</p>
      ) : (
        <ul className={styles.rxList}>
          {sorted.map((r, i) => {
            const meta = REACTION_META[r.reaction_type];
            const label = meta?.label ?? r.reaction_type;
            return (
              <li key={r.reaction_type} className={styles.rx}>
                <span
                  className={styles.rxIco}
                  role="img"
                  aria-label={label}
                  title={label}
                >
                  {meta ? (
                    <span
                      className={cn(styles.emo, notoColorEmoji.className)}
                      aria-hidden="true"
                    >
                      {meta.emoji}
                    </span>
                  ) : (
                    <span className={styles.rxName} aria-hidden="true">
                      {r.reaction_type}
                    </span>
                  )}
                </span>
                <span className={styles.rxTrack} aria-hidden="true">
                  <i
                    style={{
                      width: `${(r.count / max) * 100}%`,
                      transitionDelay: `${(0.1 * (i + 1)).toFixed(1)}s, 0s`,
                    }}
                  />
                </span>
                <span
                  ref={countUp}
                  className={cn("num", styles.rxNum)}
                  data-count={r.count}
                  data-wait={100 * (i + 1)}
                >
                  {formatCount(r.count)}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
  // 読み込み中の枠は hydrate されないことがあるので、Reveal に入れない（AverageChart と同じ）。
  return sorted ? <Reveal delay={0.08}>{card}</Reveal> : <div>{card}</div>;
}
