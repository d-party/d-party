---
name: dependabot-review-and-merge
description: Review, verify and merge the open Dependabot PRs on the d-party monorepo (backend / extension / frontend). Reads every intermediate release note for breaking changes, greps the codebase for the affected imports and APIs, runs the real test/build gates locally, and only then merges. Use when asked to handle, review, triage or merge dependency update PRs ("Dependabot の PR を見て", "依存更新をマージして", "この bump は安全か"), including a single Dependabot PR or one whose CI is red from a breaking change. The maintenance skill runs this as its Dependabot stage; use maintenance instead when the request is the whole upkeep cycle through a release.
---

# Dependabot review & merge (d-party)

依存更新 PR を「CI が緑だから」でマージしない。**中間バージョンを含む全リリースノートを読み、
実際に使っている import / API を照合し、ローカルで動かして**から初めてマージする。

このリポジトリは monorepo。Dependabot PR は**すべて `d-party/d-party` に立つ**
（`.github/dependabot.yml` に 5 つの ecosystem が定義されている）:

| ecosystem | 対象 | `gates.sh` の区分（§4） | PR の CI にしか無い検査 |
| --- | --- | --- | --- |
| `uv` (`/backend`) | backend の Python 依存 | `backend`（イメージに入るものは `docker` も） | — |
| `npm` (`/`) | extension + frontend（**ロックファイルは 1 本**） | `web bundle smoke` | Docker smoke |
| `docker` (`/backend`, `/frontend`) | ベースイメージ | `docker` | hadolint · dockle · Docker smoke |
| `docker-compose` (`/`) | compose のイメージ（nginx · postgres · redis · k6） | `compose nginx backend` | — |
| `github-actions` (`/`) | ワークフロー | `repo` | — |

> **npm の PR は 1 本で両パッケージを動かしうる。** ロックファイルがルートに 1 本
> しかないため、`extension/package.json` だけを触る PR でも `pnpm-lock.yaml` の
> 解決結果が frontend に波及することがある。`web` は両パッケージぶんを回す。

§2 · §3 の調査は `.claude/skills/maintenance/investigation.md` の手順
（ライブラリの差分と供給元の確認まで）で行う。

## 1. 棚卸し

```bash
gh pr list -R d-party/d-party --author "app/dependabot" --state open \
  --json number,title,headRefName,mergeable,mergeStateStatus
```

各 PR の本文・変更ファイル・チェック結果を取得して保存する（本文に Dependabot が
release notes / commits を埋め込んでいる）:

```bash
gh pr view <N> -R d-party/d-party --json number,title,body,files,statusCheckRollup,headRefOid
```

`files` を見れば、その PR が backend / extension / frontend のどれに効くかが分かる。

**最初に赤い PR を特定する。** 赤い PR は本物の破壊的変更を示していることが多く、
そこが一番読む価値のある情報源になる。`gh run view <id> -R d-party/d-party --log-failed` で
実際のエラー行まで降りる。

## 2. 破壊的変更の調査（ここを省略しない）

major bump と、**minor でもフレームワーク本体**（Django の x.Y、Next.js、Vite 等）は
必ず一次情報を読む。Dependabot の PR 本文は commit 一覧だけのことがあるので、
WebFetch で公式の移行ガイド / CHANGELOG を取りに行く。

- Django: `https://docs.djangoproject.com/en/<X.Y>/releases/<X.Y>/`（backwards-incompatible + deprecations）
- Next.js: `https://nextjs.org/docs/app/guides/upgrading/version-<N>`
- Vite: `https://vite.dev/guide/migration`
- npm パッケージ一般: GitHub Releases、無ければ `raw.githubusercontent.com/<org>/<repo>/main/CHANGELOG.md`、
  または公式ドキュメントの migration ページ

**現在 → 目標の間の全バージョン**を見る。12.40.0 → 13.1.1 なら 13.0.0 の breaking と
13.1.0 / 13.1.1 の修正まで。途中の major を飛ばさない。

## 3. コードとの照合

読んだ breaking change を、**このリポジトリが実際に使っているか**で潰す。
「該当なし」を確認するまでが調査。

```bash
# 例: Django 6.1 の backwards-incompatible 項目を総当たりで潰す
grep -rnE "EMAIL_BACKEND|send_mail|RemoteUserMiddleware|select_related\(\)|values_list\(|JSONField|list_select_related|RawSQL|\.union\(" \
  --include=*.py . | grep -v "/.venv/\|/migrations/"

# 例: framer-motion v13 は @emotion/is-prop-valid の暗黙依存を削除しただけ
#     monorepo なので両パッケージを見る
grep -rn "isValidProp\|is-prop-valid\|MotionConfig\|motion(" extension/src frontend/src

# 例: import 形態が変わるもの（default export 廃止など）
grep -rn "from \"<package>\"" extension/src frontend/src
```

DB / ランタイムの下限も見る（Django 6.1 は PostgreSQL 15+、Next 16 は Node 20.9+）。
`compose.yml` と `infra/helm/d-party/values.yaml` の実際のバージョンと突き合わせる。

## 4. ローカル検証

CI は **PR 単体**しか見ていない。付加価値は「**全部入れた最終状態**」を試すこと。

検査は `.claude/skills/maintenance/scripts/gates.sh <区分...>` で回す（区分は冒頭の表）。CI と同じ
検査を turbo のキャッシュ無しで回し、backend のダミー env · postgres の起動 · frontend の
本番サーバを起動してのページ · DOM 契約 · OG 画像の確認まで持っている。結果は表で出て、落ちた
検査はログの末尾が出る。

**必ず control を取る。** 失敗を見たら、まず `origin/main` で同じ区分を回して
「その失敗が bump 由来か、元から落ちているか」を切り分ける。切り分けずに
「依存が壊した」と報告しない。

### 全 PR を束ねた最終状態を作る

lockfile は必ず衝突するので、`package.json` を最終形にしてから再生成する。**ルートで**作業すること:

```bash
git checkout -B verify-combined origin/main
git merge --no-edit origin/dependabot/npm_and_yarn/main/<group-branch>   # group はだいたい綺麗に入る
# 単体 PR は package.json の 1 行だけなので、その差分を確認して直接当てる
git diff origin/main...origin/dependabot/npm_and_yarn/main/<branch> -- '*/package.json'
# → 目標バージョンへ書き換えてから（ロックファイルはルートの 1 本だけ）
pnpm install --no-frozen-lockfile

.claude/skills/maintenance/scripts/gates.sh web bundle smoke
```

**ビルドが通っただけで終わらせない。** `smoke` が frontend を実際に起動して叩く（`web` と
同じ実行で回す）。

## 5. 判定とマージ

squash 運用。マージは**調査した commit に縛る**（§1 で取った `headRefOid` を控えておく）:

```bash
gh pr merge <N> -R d-party/d-party --squash --delete-branch --match-head-commit <調査した headRefOid>
```

調査からマージまでの間に Dependabot が rebase · recreate すると、head が変わり、確かめていない
解決結果が入りうる。照合で拒否されたら、`.claude/skills/maintenance/scripts/depdiff.sh lock` で
差を取り直し、調査した版と同じなら新しい head を控え直す（版が変わっていたら調査し直す）。

**lockfile 衝突の連鎖に注意。** ロックファイルがルートに 1 本しかないため、
npm の PR は**どのパッケージ向けでも互いに衝突する**。1 つマージするたびに
残りが DIRTY になる。手順:

1. 1 つマージする
2. 残りに `gh pr comment <N> -R d-party/d-party --body "@dependabot rebase"`
3. `mergeable`/`mergeStateStatus` が `MERGEABLE`/`CLEAN` に戻るまでポーリング
4. rebase 後の **新しい commit で CI が緑になったことを確認**し、上のとおり差を取り直して
   控えを更新してから次をマージ

依存の記述箇所が離れていれば（`dependencies` と `devDependencies` など）衝突せず
そのままマージできることもある。毎回状態を見てから判断する。

## 6. 破壊的変更で落ちている PR の扱い

バージョン bump 単体ではビルドが通らない場合、**移行コードは bump と同じ PR に載せる**
（別 PR に分けると main が壊れる期間ができる）。Dependabot のブランチに直接
commit を push してよい（以後 Dependabot はその PR を更新しなくなるが、直後にマージするなら問題ない）。

```bash
git checkout -B fix-<pkg> origin/dependabot/npm_and_yarn/main/<branch>
git rebase origin/main            # 衝突は package.json を最終形にして pnpm install で lock 再生成
# 移行コードを当てる
# 依存 bump commit と移行 commit は分ける（dependabot の commit を汚さない）
git push --force-with-lease origin HEAD:dependabot/npm_and_yarn/main/<branch>
```

実例（lottie-react v2 → v3）: default export 廃止 + `animationData` → `src` +
`loop`/`autoplay` の既定値が `true` → `false`。呼び出し側が両方明示していれば
挙動は変わらない、というところまで確認して初めて「安全」と言える。

## 7. 報告

PR ごとに、**何を読んで・何を grep して・何を実行して・結果どうだったか**を書く。
- マージしたもの / 見送ったものと、その理由
- 破壊的変更のうち「該当なし」と判断した根拠
- 挙動が変わるが壊れてはいない点（要フォローアップ）は別立てで明示する

CI が緑でも挙動が変わるものは見逃されやすい。例: Next 16 は `scroll-behavior: smooth` を
ナビゲーション時に上書きしなくなった（`<html data-scroll-behavior="smooth">` が必要）、
`next build` が `tsconfig.json` を書き換える、など。
