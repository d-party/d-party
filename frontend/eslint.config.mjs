import js from "@eslint/js";
import nextPlugin from "@next/eslint-plugin-next";
import reactHooks from "eslint-plugin-react-hooks";
import storybook from "eslint-plugin-storybook";
import globals from "globals";
import tseslint from "typescript-eslint";

/**
 * 外側の層への import を禁じる設定（frontend/AGENTS.md の「層」）。`@/` の別名と相対パスの両方を塞ぐ。
 * 内側から lib ← infrastructure ← components ← app。
 */
function layerBoundaries() {
  const outer = {
    lib: ["infrastructure", "components", "app"],
    infrastructure: ["components", "app"],
    components: ["app"],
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
            message: `${layer}/ は ${target}/ を import しない（frontend/AGENTS.md の層）。`,
          })),
        },
      ],
    },
  }));
}

export default tseslint.config(
  {
    ignores: [
      ".next/**",
      "src/infrastructure/api/generated/**",
      "next-env.d.ts",
      "storybook-static/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  ...storybook.configs["flat/recommended"],
  {
    languageOptions: {
      globals: { ...globals.browser },
    },
    plugins: {
      "react-hooks": reactHooks,
      "@next/next": nextPlugin,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      ...nextPlugin.configs["core-web-vitals"].rules,
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
    },
  },
  // 層の依存方向。内側は外側を import しない。
  ...layerBoundaries(),
  // 手で走らせる Node の script（`node frontend/scripts/…`）。
  {
    files: ["scripts/**/*.mjs"],
    languageOptions: { globals: { ...globals.node } },
  },
);
