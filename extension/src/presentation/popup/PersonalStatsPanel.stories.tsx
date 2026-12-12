import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";

import { installChromeMock } from "@/components/storybookChromeMock";
import {
  PERSONAL_STATS_STORAGE_KEY,
  emptyStats,
  statsToStorage,
  type PersonalStats,
} from "@/domain/personalStats";

import { PersonalStatsPanel } from "./PersonalStatsPanel";

/**
 * `items` are the `chrome.storage.sync` items, stored as is. `page` frames it like the
 * settings tab (a wide `@container`) instead of the 360px popup.
 */
function withStorage(
  items: Record<string, unknown>,
  { page = false }: { page?: boolean } = {},
): Decorator {
  return (Story) => {
    installChromeMock(items);
    return (
      <div
        className={
          page
            ? "@container w-[760px] bg-background p-4 text-foreground"
            : "w-[360px] bg-background p-4 text-foreground"
        }
      >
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

/** A returning user with plenty of accumulated activity (popup: no effect counts). */
export const Populated: Story = {
  decorators: [withStorage(statsToStorage(populated))],
};

/** The settings tab also shows the effect counts. */
export const SettingsTab: Story = {
  args: { layout: "page" },
  decorators: [withStorage(statsToStorage(populated), { page: true })],
};

/**
 * Stats saved before effects were counted (only `personal_stats`): the effect counts
 * read as zero.
 */
export const BeforeEffects: Story = {
  args: { layout: "page" },
  decorators: [
    withStorage(
      {
        [PERSONAL_STATS_STORAGE_KEY]:
          statsToStorage(populated)[PERSONAL_STATS_STORAGE_KEY],
      },
      { page: true },
    ),
  ],
};

/** First run: nothing recorded yet. */
export const Empty: Story = {
  decorators: [withStorage(statsToStorage(emptyStats()))],
};
