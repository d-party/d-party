/**
 * oxlint の共通の設定。extension · frontend · packages/ui の `oxlint.config.ts` が `extends` で読む
 * （各パッケージの `pnpm run lint` は、そのパッケージのディレクトリで `oxlint` を走らせる）。
 *
 * 規則は、以前の ESLint の推奨の組（`@eslint/js` · typescript-eslint · eslint-plugin-react-hooks の
 * recommended）を oxlint の名前で 1 つずつ書いたもの。oxlint のカテゴリ（`correctness` など）には
 * 頼らない（組が違い、版が上がると増える）。規則を足すときはここに書く。
 *
 * このファイルは型を import しない（ルートの node_modules には oxlint が無い）。規則の名前の
 * 書き間違いは、oxlint が設定を読む時点でエラーにする。
 */

/** TS のファイルでは型検査が受け持つので切る規則（typescript-eslint の eslint-recommended と同じ組）。 */
const OFF_FOR_TYPESCRIPT = [
  "constructor-super",
  "getter-return",
  "no-class-assign",
  "no-const-assign",
  "no-dupe-class-members",
  "no-dupe-keys",
  "no-func-assign",
  "no-import-assign",
  "no-new-native-nonconstructor",
  "no-obj-calls",
  "no-redeclare",
  "no-setter-return",
  "no-this-before-super",
  "no-undef",
  "no-unreachable",
  "no-unsafe-negation",
  "no-with",
] as const;

export const base = {
  plugins: ["typescript", "react"],
  categories: { correctness: "off" },
  env: { builtin: true, browser: true },
  options: { reportUnusedDisableDirectives: "warn" },
  rules: {
    // ── @eslint/js recommended ──────────────────────────────────────────────
    // no-dupe-args · no-octal は ES モジュール（strict mode）では構文エラーなので、oxlint には無い。
    "constructor-super": "error",
    "for-direction": "error",
    "getter-return": "error",
    "no-async-promise-executor": "error",
    "no-case-declarations": "error",
    "no-class-assign": "error",
    "no-compare-neg-zero": "error",
    "no-cond-assign": "error",
    "no-const-assign": "error",
    "no-constant-binary-expression": "error",
    "no-constant-condition": "error",
    "no-control-regex": "error",
    "no-debugger": "error",
    "no-delete-var": "error",
    "no-dupe-class-members": "error",
    "no-dupe-else-if": "error",
    "no-dupe-keys": "error",
    "no-duplicate-case": "error",
    "no-empty": "error",
    "no-empty-character-class": "error",
    "no-empty-pattern": "error",
    "no-empty-static-block": "error",
    "no-ex-assign": "error",
    "no-extra-boolean-cast": "error",
    "no-fallthrough": "error",
    "no-func-assign": "error",
    "no-global-assign": "error",
    "no-import-assign": "error",
    "no-invalid-regexp": "error",
    "no-irregular-whitespace": "error",
    "no-loss-of-precision": "error",
    "no-misleading-character-class": "error",
    "no-new-native-nonconstructor": "error",
    "no-nonoctal-decimal-escape": "error",
    "no-obj-calls": "error",
    "no-prototype-builtins": "error",
    "no-redeclare": "error",
    "no-regex-spaces": "error",
    "no-self-assign": "error",
    "no-setter-return": "error",
    "no-shadow-restricted-names": "error",
    "no-sparse-arrays": "error",
    "no-this-before-super": "error",
    "no-unassigned-vars": "error",
    // no-undef · no-useless-assignment は oxlint では nursery（作りかけ）の扱い。ESLint と同じく有効にする。
    "no-undef": "error",
    "no-unexpected-multiline": "error",
    "no-unreachable": "error",
    "no-unsafe-finally": "error",
    "no-unsafe-negation": "error",
    "no-unsafe-optional-chaining": "error",
    "no-unused-labels": "error",
    "no-unused-private-class-members": "error",
    "no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
    "no-useless-assignment": "error",
    "no-useless-backreference": "error",
    "no-useless-catch": "error",
    "no-useless-escape": "error",
    "no-with": "error",
    "preserve-caught-error": "error",
    "require-yield": "error",
    "use-isnan": "error",
    "valid-typeof": "error",

    // ── typescript-eslint recommended ───────────────────────────────────────
    "no-array-constructor": "error",
    "no-unused-expressions": "error",
    "typescript/ban-ts-comment": "error",
    "typescript/no-duplicate-enum-values": "error",
    "typescript/no-empty-object-type": "error",
    "typescript/no-explicit-any": "error",
    "typescript/no-extra-non-null-assertion": "error",
    "typescript/no-misused-new": "error",
    "typescript/no-namespace": "error",
    "typescript/no-non-null-asserted-optional-chain": "error",
    "typescript/no-require-imports": "error",
    "typescript/no-this-alias": "error",
    "typescript/no-unnecessary-type-constraint": "error",
    "typescript/no-unsafe-declaration-merging": "error",
    "typescript/no-unsafe-function-type": "error",
    "typescript/no-wrapper-object-types": "error",
    "typescript/prefer-as-const": "error",
    "typescript/prefer-namespace-keyword": "error",
    "typescript/triple-slash-reference": "error",

    // ── eslint-plugin-react-hooks recommended（React Compiler の規則を含む）──
    // config · gating は oxlint に無い（コンパイラの設定を持たないため）。
    "react/rules-of-hooks": "error",
    "react/exhaustive-deps": "warn",
    "react/static-components": "error",
    "react/use-memo": "error",
    "react/preserve-manual-memoization": "error",
    "react/incompatible-library": "warn",
    "react/immutability": "error",
    "react/globals": "error",
    "react/refs": "error",
    "react/set-state-in-effect": "error",
    "react/error-boundaries": "error",
    "react/purity": "error",
    "react/set-state-in-render": "error",
    "react/unsupported-syntax": "warn",
  },
  overrides: [
    {
      files: ["**/*.{ts,tsx,mts,cts}"],
      rules: {
        ...Object.fromEntries(OFF_FOR_TYPESCRIPT.map((rule) => [rule, "off"])),
        "no-var": "error",
        "prefer-const": "error",
        "prefer-rest-params": "error",
        "prefer-spread": "error",
      },
    },
    {
      // Storybook の render 関数は、名前が小文字でも hook を呼べる（eslint-plugin-storybook と同じ）。
      files: ["**/*.stories.{ts,tsx}"],
      rules: { "react/rules-of-hooks": "off" },
    },
  ],
};

type RestrictedPath = { name: string; message: string };

/**
 * Storybook の型は、フレームワークのパッケージ（`@storybook/react-vite` · `@storybook/nextjs-vite`）から取る
 * （以前の eslint-plugin-storybook の no-renderer-packages）。packages/ui の stories は両アプリの Storybook から
 * 読まれるので、レンダラの `@storybook/react` から取る（packages/ui では使わない）。
 */
export const STORYBOOK_RENDERER: RestrictedPath = {
  name: "@storybook/react",
  message:
    "Storybook の型はフレームワークのパッケージ（@storybook/react-vite · @storybook/nextjs-vite）から取る。",
};

/**
 * 外側の層への import を禁じる設定（各パッケージの AGENTS.md の層）。`@/` の別名と相対パスの両方を塞ぐ。
 * `outer` は 層 → その層が import してはいけない層。`guide` はメッセージに添える参照先。
 * `paths` は全体で禁じる import。override は規則の設定を丸ごと置き換えるので、層ごとの設定にも入れる。
 */
export function layerBoundaries(
  outer: Record<string, string[]>,
  guide: string,
  paths: RestrictedPath[] = [],
) {
  return Object.entries(outer).map(([layer, forbidden]) => ({
    files: [`src/${layer}/**/*.{ts,tsx}`],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths,
          patterns: forbidden.map((target) => ({
            group: [`@/${target}`, `@/${target}/**`, `**/../${target}`, `**/../${target}/**`],
            message: `${layer}/ は ${target}/ を import しない（${guide}）。`,
          })),
        },
      ],
    },
  }));
}
