import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";

import {
  PERSONAL_STATS_STORAGE_KEY,
  emptyStats,
  type PersonalStats,
} from "@/domain/personalStats";

import { PersonalStatsPanel } from "./PersonalStatsPanel";
import { installChromeMock } from "./storybookChromeMock";

/** `stats` is stored as is; the panel reads it through `normalizeStats`. */
function withStats(stats: PersonalStats | Record<string, unknown>): Decorator {
  return (Story) => {
    installChromeMock({ [PERSONAL_STATS_STORAGE_KEY]: stats });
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
  decorators: [withStats(populated)],
};

/** Stats saved before effects were counted (no `effectsByType`): the effect counts read as zero. */
export const BeforeEffects: Story = {
  decorators: [
    withStats(
      Object.fromEntries(
        Object.entries(populated).filter(([key]) => key !== "effectsByType"),
      ),
    ),
  ],
};

/** First run: nothing recorded yet. */
export const Empty: Story = {
  decorators: [withStats(emptyStats())],
};
