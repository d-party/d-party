import type { Meta, StoryObj } from "@storybook/react-vite";

import { SAMPLE_FIXED_ROOMS } from "@/components/fixedRoomSamples";
import type {
  CreateFixedRoomResult,
  FixedRoomOption,
} from "@/domain/fixedRooms";
import type { User } from "@/domain/protocol";

import { Sidebar } from "./Sidebar";
import type { FixedRoomSource } from "./sidebar/FixedRoomPicker";
import { SidebarStore } from "./sidebarStore";

/** 架空のデータ（利用マニュアルと同じ作品と参加者）。 */
const EPISODE = "星降る町の喫茶店 第3話「ふたりの約束」";

const USERS: User[] = [
  { user_id: "1", user_name: "さくら", user_icon: "FaCat", is_host: true },
  { user_id: "2", user_name: "たけし", user_icon: "FaUserNinja" },
  { user_id: "3", user_name: "ゆうき", user_icon: "FaDog" },
];

const created: CreateFixedRoomResult = {
  ok: true,
  room: {
    ...SAMPLE_FIXED_ROOMS[2],
    code: "Nw5XrE3tYq8B",
    name: "新しい常設ルーム",
  },
};

function source(
  rooms: FixedRoomOption[] | null,
  { wait = false }: { wait?: boolean } = {},
): FixedRoomSource {
  return {
    load: () => (wait ? new Promise<never>(() => {}) : Promise.resolve(rooms)),
    create: () => Promise.resolve(created),
  };
}

function frame(store: SidebarStore, fixedRooms: FixedRoomSource) {
  return (
    <div className="flex h-[600px] justify-end bg-neutral-300 p-3">
      <Sidebar
        store={store}
        onCreateRoom={() => store.setJoined(true)}
        onLeave={() => store.hide()}
        onDeleteRoom={() => store.resetToCreate()}
        onUpdateRoomSettings={(settings) => store.setRoomSettings(settings)}
        onTabChange={() => {}}
        fixedRooms={fixedRooms}
        onLoadFixedRoom={() => store.setJoined(true)}
      />
    </div>
  );
}

const meta: Meta<typeof Sidebar> = {
  title: "Party/FixedRoom",
  component: Sidebar,
  parameters: { layout: "fullscreen" },
};

export default meta;

type Story = StoryObj<typeof Sidebar>;

function creating(): SidebarStore {
  const store = new SidebarStore();
  store.setMode("create");
  store.setShareTitle(EPISODE);
  return store;
}

/** 作成画面。「ルームを作成」の下に「常設ルームに読み込む」が出る。 */
export const CreatePanel: Story = {
  render: () => frame(creating(), source(SAMPLE_FIXED_ROOMS)),
};

/** 読み込み先を選ぶ。オーナーのもの · 入ったことのあるもの。オーナーだけが読み込める常設ルームは選べない。 */
export const Picker: Story = {
  render: () => {
    const store = creating();
    store.setPickingFixedRoom(true);
    return frame(store, source(SAMPLE_FIXED_ROOMS));
  },
};

/** 常設ルームがまだ無い。 */
export const PickerEmpty: Story = {
  render: () => {
    const store = creating();
    store.setPickingFixedRoom(true);
    return frame(store, source([]));
  },
};

/** 一覧を取っている間。 */
export const PickerLoading: Story = {
  render: () => {
    const store = creating();
    store.setPickingFixedRoom(true);
    return frame(store, source(null, { wait: true }));
  },
};

/** 一覧を取れなかった。 */
export const PickerFailed: Story = {
  render: () => {
    const store = creating();
    store.setPickingFixedRoom(true);
    return frame(store, source(null));
  },
};

function joined(): SidebarStore {
  const store = new SidebarStore();
  store.setMode("join");
  store.setJoined(true);
  store.setConnectionStatus("connected");
  store.setShareLink("http://localhost/room?code=Kp3xQ9aTm2Lw");
  store.setShareTitle(EPISODE);
  store.updateUsers(USERS);
  store.setSelfUserId("1");
  store.setFixedRoom({
    code: "Kp3xQ9aTm2Lw",
    name: "金曜アニメ会",
    icon: "FaMoon",
  });
  return store;
}

/** 常設ルームの集まりの共有タブ。リンクは常設ルームの URL。 */
export const ShareTab: Story = {
  render: () => {
    const store = joined();
    store.setActiveTab("share");
    return frame(store, source(SAMPLE_FIXED_ROOMS));
  },
};

/** 常設ルームの集まりのホストの操作タブ。ルームを消すのではなく「今回の視聴を終わる」。 */
export const OwnerControlTab: Story = {
  render: () => {
    const store = joined();
    store.setActiveTab("control");
    return frame(store, source(SAMPLE_FIXED_ROOMS));
  },
};
