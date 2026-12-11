"use client";

import type { IconType } from "react-icons";
import {
  FaBullhorn,
  FaBurst,
  FaHandsClapping,
  FaMusic,
  FaRocket,
} from "react-icons/fa6";

import { cn } from "@d-party/ui";

import { countUp } from "@/components/motion/countUp";
import { Reveal } from "@/components/motion/Reveal";
import type { EffectTypeCount } from "@/infrastructure/api/generated/model";
import { formatCount } from "@/lib/format";

import { runOnView } from "./runOnView";
import styles from "./Stats.module.css";

/**
 * backend の `effect_type` ごとのアイコン · 名前 · 色。拡張機能のエフェクトの一覧
 * （`extension/src/domain/effects.ts` の `EFFECTS`）と同じ Font Awesome のアイコンと色で、
 * 色はサイトの色の名前（`globals.css`）を使う（大拍手の黄色だけは無いので値で書く）。
 * キーは backend の `EffectType` と `test_protocol_contract.py` が突き合わせる。
 */
const EFFECT_META: Record<
  string,
  { label: string; icon: IconType; color: string }
> = {
  fireworks: { label: "花火", icon: FaBurst, color: "var(--fw)" },
  clap: { label: "大拍手", icon: FaHandsClapping, color: "#ffd23f" },
  party: { label: "パーティー", icon: FaMusic, color: "var(--party)" },
  cracker: { label: "クラッカー", icon: FaBullhorn, color: "var(--cracker)" },
  missile: { label: "ミサイル", icon: FaRocket, color: "var(--missile)" },
};

const PLACEHOLDER_ROWS = 5;

/**
 * エフェクトの種類ごとの累計（多い順。見えたら棒が上から順に伸び、数字を数え上げる）。
 * リアクションの `Reactions` と同じ形で、アイコンは絵文字ほど見分けやすくないので名前も並べる。
 */
export function Effects({
  effects,
}: {
  /** 読み込み中は undefined。取れなかったら null（「データがありません」）。 */
  effects: EffectTypeCount[] | null | undefined;
}): React.JSX.Element {
  const sorted =
    effects === undefined
      ? undefined
      : [...(effects ?? [])].sort((a, b) => b.count - a.count);
  const max = Math.max(1, ...(sorted ?? []).map((e) => e.count));

  const card = (
    <section
      ref={sorted ? runOnView : undefined}
      className={cn("card c-party", styles.chart)}
      aria-labelledby="t-fx"
    >
      <h2 id="t-fx" className={styles.chartTitle}>
        エフェクト種別ごとの累計
      </h2>
      {sorted === undefined ? (
        <ul className={styles.rxList} aria-hidden="true">
          {Array.from({ length: PLACEHOLDER_ROWS }, (_, i) => (
            <li key={i} className={cn(styles.rx, styles.fx)}>
              <span className={styles.rxIco}>
                <span className={cn(styles.ph, styles.phIco)} />
              </span>
              <span className={cn(styles.ph, styles.phFxName)} />
              <span className={styles.rxTrack} />
              <span className={cn(styles.ph, styles.phRx)} />
            </li>
          ))}
        </ul>
      ) : sorted.length === 0 ? (
        <p className={styles.empty}>データがありません。</p>
      ) : (
        <ul className={styles.rxList}>
          {sorted.map((e, i) => {
            const meta = EFFECT_META[e.effect_type];
            const Icon = meta?.icon;
            return (
              <li
                key={e.effect_type}
                className={cn(styles.rx, styles.fx)}
                style={
                  meta
                    ? ({ "--c": meta.color } as React.CSSProperties)
                    : undefined
                }
              >
                <span className={styles.rxIco} aria-hidden="true">
                  {Icon && <Icon className={styles.fxIcon} />}
                </span>
                <span className={styles.fxName}>
                  {meta?.label ?? e.effect_type}
                </span>
                <span className={styles.rxTrack} aria-hidden="true">
                  <i
                    style={{
                      width: `${(e.count / max) * 100}%`,
                      transitionDelay: `${(0.1 * (i + 1)).toFixed(1)}s, 0s`,
                    }}
                  />
                </span>
                <span
                  ref={countUp}
                  className={cn("num", styles.rxNum)}
                  data-count={e.count}
                  data-wait={100 * (i + 1)}
                >
                  {formatCount(e.count)}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
  // 読み込み中の枠は hydrate されないことがあるので、Reveal に入れない（Reactions と同じ）。
  return sorted ? <Reveal delay={0.08}>{card}</Reveal> : <div>{card}</div>;
}
