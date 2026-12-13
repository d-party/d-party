import type { Meta, StoryObj } from "@storybook/nextjs-vite";

import { Header } from "./Header";

/**
 * サイトのヘッダー。いまのページ（`usePathname`）のナビに `aria-current="page"` が付く。
 * 640px 以下で「ホーム」が消えてダウンロードがアイコンだけに、480px 以下でロゴの文字が消える。
 */
const meta: Meta<typeof Header> = {
  title: "Layout/Header",
  component: Header,
  parameters: {
    layout: "fullscreen",
    nextjs: { appDirectory: true, navigation: { pathname: "/" } },
  },
};

export default meta;
type Story = StoryObj<typeof Header>;

/** トップ（「ホーム」が今のページ）。 */
export const Home: Story = {};

/** 使い方の章（`/docs/*` でも「使い方」が今のページ）。 */
export const DocsChapter: Story = {
  parameters: { nextjs: { navigation: { pathname: "/docs/sync" } } },
};

/** プライバシーポリシー · ロビー · 404 は、どのナビも今のページにならない。 */
export const NoCurrent: Story = {
  parameters: { nextjs: { navigation: { pathname: "/privacy" } } },
};

/** スマホ（414px）: ホームはロゴが兼ね、ダウンロードはアイコンだけ、ロゴの文字は消える。 */
export const Mobile: Story = {
  parameters: { nextjs: { navigation: { pathname: "/qa" } } },
  globals: { viewport: { value: "mobile2", isRotated: false } },
};
