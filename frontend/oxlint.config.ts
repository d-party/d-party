import { defineConfig } from "oxlint";

import { base, layerBoundaries, STORYBOOK_RENDERER } from "../oxlint.base.ts";

export default defineConfig({
  extends: [base],
  plugins: ["typescript", "react", "nextjs"],
  ignorePatterns: [
    ".next/**",
    "src/infrastructure/api/generated/**",
    "next-env.d.ts",
    "storybook-static/**",
  ],
  rules: {
    "no-restricted-imports": ["error", { paths: [STORYBOOK_RENDERER] }],
    // @next/eslint-plugin-next の core-web-vitals。no-location-assign-relative-destination は oxlint に無い。
    "nextjs/google-font-display": "warn",
    "nextjs/google-font-preconnect": "warn",
    "nextjs/inline-script-id": "error",
    "nextjs/next-script-for-ga": "warn",
    "nextjs/no-assign-module-variable": "error",
    "nextjs/no-async-client-component": "warn",
    "nextjs/no-before-interactive-script-outside-document": "warn",
    "nextjs/no-css-tags": "warn",
    "nextjs/no-document-import-in-page": "error",
    "nextjs/no-duplicate-head": "error",
    "nextjs/no-head-element": "warn",
    "nextjs/no-head-import-in-document": "error",
    "nextjs/no-html-link-for-pages": "error",
    "nextjs/no-img-element": "warn",
    "nextjs/no-page-custom-font": "warn",
    "nextjs/no-script-component-in-head": "error",
    "nextjs/no-styled-jsx-in-document": "warn",
    "nextjs/no-sync-scripts": "error",
    "nextjs/no-title-in-document-head": "warn",
    "nextjs/no-typos": "warn",
    "nextjs/no-unwanted-polyfillio": "warn",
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
