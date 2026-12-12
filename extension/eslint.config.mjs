import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import reactHooks from "eslint-plugin-react-hooks";
import storybook from "eslint-plugin-storybook";
import globals from "globals";
import tseslint from "typescript-eslint";

/** 外側の層への import を禁じる設定。`@/` の別名と相対パスの両方を塞ぐ。 */
function layerBoundaries() {
  const outer = {
    domain: [
      "application",
      "infrastructure",
      "presentation",
      "components",
      "manual",
    ],
    application: ["infrastructure", "presentation", "components", "manual"],
    infrastructure: ["presentation", "components", "manual"],
    // 共有の部品は、それを使う注入先（popup · options · content script）に依存しない。
    components: ["presentation", "manual"],
    presentation: ["manual"],
  };
  return Object.entries(outer).map(([layer, forbidden]) => ({
    files: [`src/${layer}/**/*.{ts,tsx}`],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: forbidden.map((target) => ({
            group: [
              `@/${target}`,
              `@/${target}/**`,
              `**/../${target}`,
              `**/../${target}/**`,
            ],
            message: `${layer}/ は ${target}/ を import しない（extension/AGENTS.md のレイヤ）。`,
          })),
        },
      ],
    },
  }));
}

export default defineConfig(
  globalIgnores([
    "dist/**",
    "storybook-static/**",
    "src/infrastructure/api/generated/**",
  ]),
  js.configs.recommended,
  tseslint.configs.recommended,
  reactHooks.configs.flat.recommended,
  storybook.configs["flat/recommended"],
  {
    // 開発用の node スクリプト（playwright でページを動かす）。store/src はストアの画像を作るもの。
    files: ["scripts/**/*.mjs", "store/src/**/*.mjs"],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
  {
    // 同期のテスト（node --test）。
    files: ["tests/**/*.mjs"],
    languageOptions: { globals: { ...globals.node } },
  },
  // レイヤの依存方向（AGENTS.md の src/ の構成）。内側は外側を import しない。
  // domain ← application ← infrastructure ← components ← presentation ← manual。
  ...layerBoundaries(),
  {
    languageOptions: {
      globals: { ...globals.browser, ...globals.webextensions },
    },
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
    },
  },
);
