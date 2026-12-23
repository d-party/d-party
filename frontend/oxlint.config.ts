import { defineConfig } from "oxlint";

import { base, layerBoundaries, STORYBOOK_RENDERER } from "../oxlint.base.ts";

export default defineConfig({
  extends: [base],
  // base のプラグインに nextjs を足す（今の版は nextjs だけでも足されるが、並べておく）。
  plugins: [...base.plugins, "nextjs"],
  ignorePatterns: [
    ".next/**",
    "src/infrastructure/api/generated/**",
    "next-env.d.ts",
    "storybook-static/**",
  ],
  rules: {
    "no-restricted-imports": ["error", { paths: [STORYBOOK_RENDERER] }],
  },
  overrides: [
    // 層の依存方向。内側から lib ← infrastructure ← components ← app。
    ...layerBoundaries(
      {
        lib: ["infrastructure", "components", "app"],
        infrastructure: ["components", "app"],
        components: ["app"],
      },
      "frontend/AGENTS.md の層",
      [STORYBOOK_RENDERER],
    ),
    // 手で走らせる Node の script（`node frontend/scripts/…`）。
    {
      files: ["scripts/**/*.mjs"],
      env: { node: true },
    },
  ],
});
