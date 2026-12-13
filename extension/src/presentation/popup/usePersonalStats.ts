import { useSyncExternalStore } from "react";

import { createStorageStore } from "@/components/storageStore";
import { emptyStats, type PersonalStats } from "@/domain/personalStats";
import { ChromePersonalStatsRepository } from "@/infrastructure/storage/ChromePersonalStatsRepository";

const repo = new ChromePersonalStatsRepository();

/** Follows writes from other contexts (e.g. the player content script). */
const statsStore = createStorageStore(emptyStats, repo);

export interface UsePersonalStats {
  /** Zeros until the first read resolves. */
  stats: PersonalStats;
  reset: () => Promise<void>;
}

const reset = async (): Promise<void> => {
  statsStore.set(emptyStats());
  await repo.reset();
};

export function usePersonalStats(): UsePersonalStats {
  const stats = useSyncExternalStore(
    statsStore.subscribe,
    statsStore.getSnapshot,
  );
  return { stats, reset };
}
