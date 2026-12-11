import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";

import {
  PERSONAL_STATS_STORAGE_KEY,
  emptyStats,
  statsToStorage,
  type PersonalStats,
} from "@/domain/personalStats";

import { PersonalStatsPanel } from "./PersonalStatsPanel";
import { installChromeMock } from "./storybookChromeMock";

/** `items` are the `chrome.storage.sync` items, stored as is. */
function withStorage(items: Record<string, unknown>): Decorator {
  return (Story) => {
    installChromeMock(items);
    return (
      <div className="w-[360px] bg-background p-4 text-foreground">
        <Story />
      </div>
    );
  };
}

const populated: PersonalStats = {
  roomsCreated: 12,
  roomsJoined: 34,
  reactionsByType: {
    fav: 58,
    thumbs_up: 41,
    smile: 27,
    cry: 9,
    middle_finger: 3,
  },
  effectsByType: {
    fireworks: 7,
    clap: 12,
    party: 4,
    cracker: 9,
    missile: 2,
  },
  connectionMs: (5 * 60 + 42) * 60 * 1000, // 5時間42分
  since: new Date("2026-01-15").getTime(),
};

const meta: Meta<typeof PersonalStatsPanel> = {
  title: "Popup/PersonalStatsPanel",
  component: PersonalStatsPanel,
  parameters: { layout: "centered" },
};

export default meta;

type Story = StoryObj<typeof PersonalStatsPanel>;

/** A returning user with plenty of accumulated activity. */
export const Populated: Story = {
  decorators: [withStorage(statsToStorage(populated))],
};

/**
 * Stats saved before effects were counted (only `personal_stats`): the effect counts
 * read as zero.
 */
export const BeforeEffects: Story = {
  decorators: [
    withStorage({
      [PERSONAL_STATS_STORAGE_KEY]:
        statsToStorage(populated)[PERSONAL_STATS_STORAGE_KEY],
    }),
  ],
};

/** First run: nothing recorded yet. */
export const Empty: Story = {
  decorators: [withStorage(statsToStorage(emptyStats()))],
};
