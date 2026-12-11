/** Personal usage stats, kept in `chrome.storage.sync` and never sent to the server. */

import { EFFECT_TYPES, type EffectType } from "./effects";
import { REACTION_TYPES, type ReactionType } from "./reactions";

/** Do not rename: users' stats live under this `chrome.storage.sync` key. */
export const PERSONAL_STATS_STORAGE_KEY = "personal_stats";

/**
 * Effect counts live under their own key, not inside `personal_stats`. Versions
 * from before effects were counted read `personal_stats` keeping only the fields
 * they know and write it back on every count, so on a synced device still running
 * one of them, counts kept inside it would be wiped. Do not rename.
 */
export const PERSONAL_EFFECT_STATS_STORAGE_KEY = "personal_stats_effects";

export interface PersonalStats {
  roomsCreated: number;
  roomsJoined: number;
  reactionsByType: Record<ReactionType, number>;
  /**
   * Stored under `PERSONAL_EFFECT_STATS_STORAGE_KEY`. Counted from a later version
   * than the rest: stats saved before it read as zero.
   */
  effectsByType: Record<EffectType, number>;
  /** Milliseconds. */
  connectionMs: number;
  since: number | null;
}

function zeroReactions(): Record<ReactionType, number> {
  return Object.fromEntries(REACTION_TYPES.map((t) => [t, 0])) as Record<
    ReactionType,
    number
  >;
}

function zeroEffects(): Record<EffectType, number> {
  return Object.fromEntries(EFFECT_TYPES.map((t) => [t, 0])) as Record<
    EffectType,
    number
  >;
}

export function emptyStats(): PersonalStats {
  return {
    roomsCreated: 0,
    roomsJoined: 0,
    reactionsByType: zeroReactions(),
    effectsByType: zeroEffects(),
    connectionMs: 0,
    since: null,
  };
}

export function totalReactions(stats: PersonalStats): number {
  return REACTION_TYPES.reduce((sum, t) => sum + stats.reactionsByType[t], 0);
}

export function totalEffects(stats: PersonalStats): number {
  return EFFECT_TYPES.reduce((sum, t) => sum + stats.effectsByType[t], 0);
}

const count = (x: unknown): number =>
  typeof x === "number" && Number.isFinite(x) && x >= 0 ? x : 0;

/** Counts for each of `types`; missing or invalid ones become zero. */
function normalizeCounts<T extends string>(
  value: unknown,
  types: readonly T[],
  zero: () => Record<T, number>,
): Record<T, number> {
  const counts = zero();
  if (value && typeof value === "object") {
    for (const t of types) {
      counts[t] = count((value as Record<string, unknown>)[t]);
    }
  }
  return counts;
}

/**
 * `value` is what `personal_stats` holds and `effects` what
 * `PERSONAL_EFFECT_STATS_STORAGE_KEY` holds. Missing or invalid fields become zero.
 */
export function normalizeStats(
  value: unknown,
  effects?: unknown,
): PersonalStats {
  const v =
    value && typeof value === "object"
      ? (value as Record<string, unknown>)
      : {};
  return {
    roomsCreated: count(v.roomsCreated),
    roomsJoined: count(v.roomsJoined),
    reactionsByType: normalizeCounts(
      v.reactionsByType,
      REACTION_TYPES,
      zeroReactions,
    ),
    effectsByType: normalizeCounts(effects, EFFECT_TYPES, zeroEffects),
    connectionMs: count(v.connectionMs),
    since: typeof v.since === "number" && v.since > 0 ? v.since : null,
  };
}

/** Reads the stats from the `chrome.storage.sync` items under both keys. */
export function statsFromStorage(
  items: Record<string, unknown>,
): PersonalStats {
  return normalizeStats(
    items[PERSONAL_STATS_STORAGE_KEY],
    items[PERSONAL_EFFECT_STATS_STORAGE_KEY],
  );
}

/**
 * The `chrome.storage.sync` items to write. `personal_stats` keeps the shape older
 * versions know (no effect counts).
 */
export function statsToStorage(stats: PersonalStats): Record<string, unknown> {
  const { effectsByType, ...rest } = stats;
  return {
    [PERSONAL_STATS_STORAGE_KEY]: rest,
    [PERSONAL_EFFECT_STATS_STORAGE_KEY]: effectsByType,
  };
}
