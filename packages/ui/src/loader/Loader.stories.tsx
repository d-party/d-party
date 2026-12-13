import type { Meta, StoryObj } from "@storybook/react";

import { Loader, type LoaderVariant } from "./Loader";
// 使う側の CSS が読み込むもの（両アプリの Storybook で同じに見えるよう、story では自分で読む）。
import "./loader.css";

/**
 * 読み込み中の表示。表示のたびに「乾杯 · 注ぐ · シャンパンタワー」から 1 つを選ぶ（再読み込みで変わる）。
 * 注ぐ · タワーは、注ぎ直すたびに液の色が 3 色から変わる。
 */
const meta: Meta<typeof Loader> = {
  title: "UI/Loader",
  component: Loader,
  parameters: { layout: "centered" },
  argTypes: {
    size: { control: { type: "inline-radio" }, options: ["lg", "md", "sm"] },
    variant: {
      control: { type: "inline-radio" },
      options: [undefined, "toast", "pour", "tower"],
    },
  },
  args: { caption: "ルームに接続しています…" },
};

export default meta;
type Story = StoryObj<typeof Loader>;

/** 大きい表示（160px）。どれが出るかは表示のたび。 */
export const Random: Story = {};

/** 乾杯: 3 つのカクテルが同時にカチン。2 回目は 1 つが遅れ、追い付いてそろった時に光る。 */
export const Toast: Story = { args: { variant: "toast" } };

/** 注ぐ: 銀のシェーカーから注がれて満ち、きらめいて空に戻る。注ぐたびに色が変わる。 */
export const Pour: Story = { args: { variant: "pour" } };

/** シャンパンタワー: 上の段から順に満ちてあふれる。注ぐたびに色が変わる。 */
export const Tower: Story = { args: { variant: "tower" } };

const VARIANTS: LoaderVariant[] = ["toast", "pour", "tower"];

/** 3 つ × 使う場面（大きい表示 · カードの中 64px · ボタンの中 20px · 動きを減らす設定）。 */
export const Gallery: Story = {
  parameters: { layout: "padded" },
  render: () => (
    <div className="grid gap-4 sm:grid-cols-3">
      {VARIANTS.map((v) => (
        <div
          key={v}
          className="flex flex-col items-center gap-6 rounded-[16px] border border-border p-5"
        >
          <Loader variant={v} caption="ルームに接続しています…" />
          <div className="flex h-[150px] w-full flex-col items-center justify-center rounded-[14px] border border-white/10 bg-card">
            <Loader variant={v} size="md" caption="読み込み中" />
          </div>
          <button
            type="button"
            className="inline-flex items-center gap-2 rounded-full bg-red-600 px-5 py-2.5 text-sm font-semibold text-white"
            aria-busy="true"
            disabled
          >
            <Loader variant={v} size="sm" />
            参加する
          </button>
          <div className="flex h-[150px] w-full flex-col items-center justify-center rounded-[14px] border border-white/10 bg-card">
            <Loader variant={v} size="md" caption="動きを減らす設定" still />
          </div>
        </div>
      ))}
    </div>
  ),
};

/** ボタンを押した直後（20px · 白 1 色）。ボタンに aria-busy を付ける。読み込みに入ったことは、Loader がボタンの外の見えない status に書いて読ませる。 */
export const InButton: Story = {
  render: (args) => (
    <button
      type="button"
      className="inline-flex items-center gap-2 rounded-full bg-red-600 px-5 py-2.5 text-sm font-semibold text-white"
      aria-busy="true"
      disabled
    >
      <Loader {...args} size="sm" />
      参加する
    </button>
  ),
};

/** 動きを減らす設定の姿（静止した絵が、ゆっくり明るさだけ変わる）。 */
export const Still: Story = {
  args: { still: true, size: "md", caption: "読み込み中" },
};
