import type { Meta, StoryObj } from "@storybook/react-vite";

import { SAMPLE_FIXED_ROOMS } from "@/components/fixedRoomSamples";
import type { FixedRoomOption } from "@/domain/fixedRooms";

import { type FixedRoomsApi, FixedRoomsPanel } from "./FixedRoomsPanel";

function api(rooms: FixedRoomOption[] | null): FixedRoomsApi {
  const ok = () => Promise.resolve(true);
  return {
    load: () => Promise.resolve(rooms),
    create: () => Promise.resolve({ ok: false, reason: "failed" }),
    rename: ok,
    setOwnerOnly: ok,
    clearBookmark: ok,
    clearHistory: ok,
    rotate: ok,
    remove: ok,
    forget: () => Promise.resolve(),
  };
}

const meta: Meta<typeof FixedRoomsPanel> = {
  title: "Popup/FixedRoomsPanel",
  component: FixedRoomsPanel,
  decorators: [
    (Story) => (
      <div className="w-[360px] bg-background p-4 text-foreground">
        <Story />
      </div>
    ),
  ],
};

export default meta;

type Story = StoryObj<typeof FixedRoomsPanel>;

/** オーナーの固定ルームと、入ったことのある固定ルーム。 */
export const Default: Story = { args: { api: api(SAMPLE_FIXED_ROOMS) } };

/** まだ何も無い。 */
export const Empty: Story = { args: { api: api([]) } };

/** 取れなかった。 */
export const Failed: Story = { args: { api: api(null) } };
