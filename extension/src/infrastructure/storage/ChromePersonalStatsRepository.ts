import type { StatsRecorder } from "@/application/ports";
import type { EffectType } from "@/domain/effects";
import {
  PERSONAL_EFFECT_STATS_STORAGE_KEY,
  PERSONAL_STATS_STORAGE_KEY,
  emptyStats,
  statsFromStorage,
  statsToStorage,
  type PersonalStats,
} from "@/domain/personalStats";
import type { ReactionType } from "@/domain/reactions";

import { onSyncKeysChanged } from "./onSyncKeysChanged";

const STORAGE_KEYS = [
  PERSONAL_STATS_STORAGE_KEY,
  PERSONAL_EFFECT_STATS_STORAGE_KEY,
];

/**
 * Read-modify-write, serialized through a promise chain so quick increments do not clobber each other.
 * The stats are stored under two keys (see `PERSONAL_EFFECT_STATS_STORAGE_KEY`), written together.
 */
export class ChromePersonalStatsRepository {
  private queue: Promise<void> = Promise.resolve();

  async getAll(): Promise<PersonalStats> {
    return statsFromStorage(await chrome.storage.sync.get(STORAGE_KEYS));
  }

  /**
   * The queue itself never rejects: a failed write (sync quota, invalidated
   * extension context) must not skip the tasks queued after it.
   */
  private enqueue(task: () => Promise<void>): Promise<void> {
    this.queue = this.queue.then(task).catch(() => undefined);
    return this.queue;
  }

  /**
   * Writes only the keys whose value changed. Rewriting an unchanged key would put
   * this device's copy back over a newer one synced from another device (the
   * sync keeps the last write of each key), losing counts made there.
   */
  private mutate(fn: (stats: PersonalStats) => void): Promise<void> {
    return this.enqueue(async () => {
      const stats = await this.getAll();
      const before = serialize(statsToStorage(stats));
      if (stats.since === null) stats.since = Date.now();
      fn(stats);
      const after = statsToStorage(stats);
      const changed = Object.fromEntries(
        Object.entries(after).filter(
          ([key, value]) => JSON.stringify(value) !== before[key],
        ),
      );
      if (Object.keys(changed).length > 0) {
        await chrome.storage.sync.set(changed);
      }
    });
  }

  incrementRoomsCreated(): Promise<void> {
    return this.mutate((s) => (s.roomsCreated += 1));
  }

  incrementRoomsJoined(): Promise<void> {
    return this.mutate((s) => (s.roomsJoined += 1));
  }

  incrementReaction(type: ReactionType): Promise<void> {
    return this.mutate((s) => (s.reactionsByType[type] += 1));
  }

  incrementEffect(type: EffectType): Promise<void> {
    return this.mutate((s) => (s.effectsByType[type] += 1));
  }

  addConnectionMs(ms: number): Promise<void> {
    if (!(ms > 0)) return Promise.resolve();
    return this.mutate((s) => (s.connectionMs += Math.round(ms)));
  }

  reset(): Promise<void> {
    return this.enqueue(() =>
      chrome.storage.sync.set(statsToStorage(emptyStats())),
    );
  }

  onChange(listener: (stats: PersonalStats) => void): () => void {
    return onSyncKeysChanged(STORAGE_KEYS, () => this.getAll().then(listener));
  }
}

/** A snapshot of each item, taken before `fn` mutates the stats in place. */
function serialize(items: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(items).map(([key, value]) => [key, JSON.stringify(value)]),
  );
}

/**
 * プレイヤーのページ（dアニメストア · DMM TV）の `RoomSession` へ渡す個人統計の記録
 * （`StatsRecorder`）。書き込みの失敗は、その 1 回の記録を諦めるだけ（同期は止めない）。
 */
export function chromeStatsRecorder(
  repo: ChromePersonalStatsRepository = new ChromePersonalStatsRepository(),
): StatsRecorder {
  return {
    roomCreated: () => void repo.incrementRoomsCreated(),
    roomJoined: () => void repo.incrementRoomsJoined(),
    reactionSent: (type) => void repo.incrementReaction(type),
    effectSent: (type) => void repo.incrementEffect(type),
    connectionEnded: (durationMs) => void repo.addConnectionMs(durationMs),
  };
}
