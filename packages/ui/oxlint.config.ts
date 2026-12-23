import { defineConfig } from "oxlint";

import { base } from "../../oxlint.base.ts";

// stories は両アプリの Storybook から読まれるので、型はレンダラの @storybook/react から取る
// （extension · frontend と違い、@storybook/react を禁じない）。
export default defineConfig({ extends: [base] });
