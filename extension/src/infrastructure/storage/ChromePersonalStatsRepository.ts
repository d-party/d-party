import type { StatsRecorder } from "@/application/ports";
import {
  PERSONAL_STATS_STORAGE_KEY,
  emptyStats,
  normalizeStats,
  type PersonalStats,
} from "@/domain/personalStats";
import type { ReactionType } from "@/domain/reactions";

import { onSyncKeysChanged } from "./onSyncKeysChanged";

/** Read-modify-write, serialized through a promise chain so quick increments do not clobber each other. */
export class ChromePersonalStatsRepository {
  private queue: Promise<void> = Promise.resolve();

  async getAll(): Promise<PersonalStats> {
    const stored = await chrome.storage.sync.get([PERSONAL_STATS_STORAGE_KEY]);
    return normalizeStats(stored[PERSONAL_STATS_STORAGE_KEY]);
  }

  /**
   * The queue itself never rejects: a failed write (sync quota, invalidated
   * extension context) must not skip the tasks queued after it.
   */
  private enqueue(task: () => Promise<void>): Promise<void> {
    this.queue = this.queue.then(task).catch(() => undefined);
    return this.queue;
  }

  private mutate(fn: (stats: PersonalStats) => void): Promise<void> {
    return this.enqueue(async () => {
      const stats = await this.getAll();
      if (stats.since === null) stats.since = Date.now();
      fn(stats);
      await chrome.storage.sync.set({ [PERSONAL_STATS_STORAGE_KEY]: stats });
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

  addConnectionMs(ms: number): Promise<void> {
    if (!(ms > 0)) return Promise.resolve();
    return this.mutate((s) => (s.connectionMs += Math.round(ms)));
  }

  reset(): Promise<void> {
    return this.enqueue(() =>
      chrome.storage.sync.set({ [PERSONAL_STATS_STORAGE_KEY]: emptyStats() }),
    );
  }

  onChange(listener: (stats: PersonalStats) => void): () => void {
    return onSyncKeysChanged([PERSONAL_STATS_STORAGE_KEY], () =>
      this.getAll().then(listener),
    );
  }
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
    connectionEnded: (durationMs) => void repo.addConnectionMs(durationMs),
  };
}
