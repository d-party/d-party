import { defineConfig } from "oxlint";

import { base, layerBoundaries, STORYBOOK_RENDERER } from "../oxlint.base.ts";

export default defineConfig({
  extends: [base],
  ignorePatterns: ["dist/**", "storybook-static/**", "src/infrastructure/api/generated/**"],
  // env は extends の値に足されず置き換わるので、base の分も書く。
  env: { ...base.env, webextensions: true },
  rules: {
    "no-restricted-imports": ["error", { paths: [STORYBOOK_RENDERER] }],
  },
  overrides: [
    {
      // 開発用の node スクリプト（playwright でページを動かす）。store/src はストアの画像を作るもの。
      files: ["scripts/**/*.mjs", "store/src/**/*.mjs"],
      env: { node: true },
    },
    {
      // 同期のテスト（node --test）。
      files: ["tests/**/*.mjs"],
      env: { node: true },
    },
    // レイヤの依存方向（AGENTS.md の src/ の構成）。内側は外側を import しない。
    // domain ← application ← infrastructure ← components ← presentation ← manual。
    ...layerBoundaries(
      {
        domain: ["application", "infrastructure", "presentation", "components", "manual"],
        application: ["infrastructure", "presentation", "components", "manual"],
        infrastructure: ["presentation", "components", "manual"],
        // 共有の部品は、それを使う注入先（popup · options · content script）に依存しない。
        components: ["presentation", "manual"],
        presentation: ["manual"],
      },
      "extension/AGENTS.md のレイヤ",
      [STORYBOOK_RENDERER],
    ),
  ],
});
