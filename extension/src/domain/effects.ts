/**
 * エフェクト: リアクションより大きい、画面全体に出す演出。種類の一覧はここだけが持つ
 * （backend は文字列として配るだけで、知らない種類は受け手が捨てる）。
 */
export const EFFECT_TYPES = [
  "fireworks",
  "clap",
  "party",
  "cracker",
  "missile",
] as const;

export type EffectType = (typeof EFFECT_TYPES)[number];

export interface EffectDef {
  id: EffectType;
  label: string;
  /** react-icons (Font Awesome 6) のキー。 */
  reactIcon: string;
  /** 一覧でアイコンに塗る色。暗い背景に置く前提。 */
  color: string;
}

/** 並びは表示順。 */
export const EFFECTS: readonly EffectDef[] = [
  { id: "fireworks", label: "花火", reactIcon: "FaBurst", color: "#ff6b81" },
  {
    id: "clap",
    label: "大拍手",
    reactIcon: "FaHandsClapping",
    color: "#ffd23f",
  },
  { id: "party", label: "パーティー", reactIcon: "FaMusic", color: "#b388ff" },
  {
    id: "cracker",
    label: "クラッカー",
    reactIcon: "FaBullhorn",
    color: "#ff9f43",
  },
  { id: "missile", label: "ミサイル", reactIcon: "FaRocket", color: "#7fc8f8" },
];

/** エフェクトを開くボタンのアイコン。 */
export const EFFECT_MENU_ICON = "FaWandMagicSparkles";

/** `id` は他の参加者から届く。 */
export function isEffect(id: string): id is EffectType {
  return (EFFECT_TYPES as readonly string[]).includes(id);
}

export function effectLabel(id: EffectType): string {
  return EFFECTS.find((e) => e.id === id)?.label ?? id;
}

/**
 * 送った後、次を送れるようになるまでの時間。全員の画面を数秒おおうので続けては送らせない。
 * backend の上限（`streamer/throttle.py` の `effect`。5 秒に 1 回）と揃える。
 */
export const EFFECT_COOLDOWN_MS = 5000;
