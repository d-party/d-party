import type { Meta, StoryObj } from "@storybook/react-vite";

import { SAMPLE_FIXED_ROOMS } from "@/components/fixedRoomSamples";
import type { FixedRoomOption } from "@/domain/fixedRooms";

import { type FixedRoomsApi, FixedRoomsPanel } from "./FixedRoomsPanel";

function api(rooms: FixedRoomOption[] | null): FixedRoomsApi {
  const ok = () => Promise.resolve(true);
  return {
    load: () => Promise.resolve(rooms),
    create: () => Promise.resolve({ ok: false, reason: "failed" }),
    edit: ok,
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

/** ポップアップ: オーナーの常設ルームと、入ったことのある常設ルームの一覧（見るだけ）。 */
export const Default: Story = { args: { api: api(SAMPLE_FIXED_ROOMS) } };

/** ポップアップ: まだ何も無い。 */
export const Empty: Story = { args: { api: api([]) } };

/** 取っている間（サイドバー · 公開サイトのロビーと同じ読み込み中の表示）。 */
export const Loading: Story = {
  args: { api: { ...api([]), load: () => new Promise(() => {}) } },
};

/** 取れなかった。 */
export const Failed: Story = { args: { api: api(null) } };

/** 設定タブ: 作る · 管理する。 */
export const Page: Story = {
  args: { api: api(SAMPLE_FIXED_ROOMS), layout: "page" },
};

/** 設定タブ: まだ何も無い。 */
export const PageEmpty: Story = { args: { api: api([]), layout: "page" } };
