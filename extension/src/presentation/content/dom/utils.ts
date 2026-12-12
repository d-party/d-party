/** `name` goes into a regular expression, so every metacharacter is escaped. */
export function getParam(
  name: string,
  url: string = window.location.href,
): string | null {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp("[?&]" + escaped + "(=([^&#]*)|&|#|$)");
  const results = regex.exec(url);
  if (!results) return null;
  if (!results[2]) return "";
  return decodeURIComponent(results[2].replace(/\+/g, " "));
}

/**
 * プレイヤーのページの開き方（`?party=create|join`）。どちらでもなければ通常の視聴（`normal`）。
 * サイドバーの `PartyMode` と同じ値。
 */
export function partyModeFromUrl(): "create" | "join" | "normal" {
  const party = getParam("party");
  return party === "create" || party === "join" ? party : "normal";
}

/**
 * Resolve `value` against `base`; null unless it is http(s). Values from the
 * page's DOM are untrusted, and a `javascript:` URL would run in the page.
 */
export function toHttpUrl(
  value: string,
  base: string = window.location.href,
): string | null {
  try {
    const url = new URL(value, base);
    return url.protocol === "http:" || url.protocol === "https:"
      ? url.href
      : null;
  } catch {
    return null;
  }
}
