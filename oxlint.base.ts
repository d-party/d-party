/**
 * oxlint の共通の設定。extension · frontend · packages/ui の `oxlint.config.ts` が `extends` で読む
 * （各パッケージの `pnpm run lint` は、そのパッケージのディレクトリで `oxlint --deny-warnings` を走らせる）。
 *
 * 規則は oxlint の既定のまま（`correctness` のカテゴリ）で、規則を 1 つずつは書かない。既定のプラグイン
 * （typescript · unicorn · oxc）に react を足す（frontend は nextjs も）。既定ではどの指摘も警告なので、
 * `--deny-warnings` で警告でも落とす。ここと各パッケージに書くのは、このリポジトリの約束（層の境界など）だけ。
 *
 * このファイルは型を import しない（ルートの node_modules には oxlint が無い）。規則の名前の
 * 書き間違いは、oxlint が設定を読む時点でエラーにする。
 */

export const base = {
  // 既定のプラグイン（typescript · unicorn · oxc）に react を足す。今の版は書かなくても既定の分が残るが、並べておく。
  plugins: ["typescript", "unicorn", "oxc", "react"],
  env: { builtin: true, browser: true },
};

type RestrictedPath = { name: string; message: string };

/**
 * Storybook の型は、フレームワークのパッケージ（`@storybook/react-vite` · `@storybook/nextjs-vite`）から取る。
 * packages/ui の stories は両アプリの Storybook から読まれるので、レンダラの `@storybook/react` から取る
 * （packages/ui では使わない）。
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
