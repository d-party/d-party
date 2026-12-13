/** 2 桁の番号（「05」）。章 · 手順 · 質問の番号と、時刻の分 · 秒。 */
export function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

const countFormat = new Intl.NumberFormat("ja-JP");

/** 数（3 桁ごとに「,」。「49,431」）。統計 · トップの実績の数字と、その数え上げ。 */
export function formatCount(n: number): string {
  return countFormat.format(n);
}
