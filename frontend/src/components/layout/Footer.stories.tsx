import type { Meta, StoryObj } from "@storybook/nextjs-vite";

import { Footer } from "./Footer";

/** サイトのフッター。1 段目に名前とリンク、2 段目に「© 年 d-party · 版」と「powered by U-Not」。 */
const meta: Meta<typeof Footer> = {
  title: "Layout/Footer",
  component: Footer,
  parameters: { layout: "fullscreen" },
};

export default meta;
type Story = StoryObj<typeof Footer>;

export const Default: Story = {};

/** スマホ（414px）: 名前とリンクが縦に並ぶ。 */
export const Mobile: Story = {
  globals: { viewport: { value: "mobile2", isRotated: false } },
};
