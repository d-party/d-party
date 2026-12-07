---
name: release
description: Cut a unified d-party release by dispatching the root release.yml workflow with a patch / minor / major version bump. Confirms the bump type with the user through explicit options before dispatching (the scheduled GitHub Actions run and the maintenance skill decide it by their own rules instead), then watches the run through the version bump, the amd64 / arm64 GHCR image builds and the Chrome Web Store upload, and finally prepends a "追加機能" section to the release notes GitHub generated. Use when asked to release, cut a version, publish, or tag d-party.
---

# Release (d-party)

d-party はモノレポで、リリースは **`release` ワークフロー 1 本**で完結する。
ローカルで tag を打たない。version を手で書き換えない。

ワークフローがやること:

1. ルートの最新タグ `vX.Y.Z` と `bump_type` から次のバージョンを算出する
2. 6 ファイルの version を書き換えて `main` へ 1 コミット、タグを打ち、GitHub Release を作る
   - `backend/pyproject.toml`（+ `backend/uv.lock`）
   - `extension/package.json` · `extension/public/manifest.json`
   - `frontend/package.json` · `packages/ui/package.json`
   - ルートの `package.json`
3. `backend` / `frontend` を **amd64 / arm64 それぞれのネイティブランナー**でビルドし、
   `ghcr.io/d-party/backend:vX.Y.Z` / `ghcr.io/d-party/frontend:vX.Y.Z` へ push する
   （Raspberry Pi の k3s で argocd-image-updater がこの semver タグを拾う）
4. 拡張機能をビルドして zip を Release に添付し、Chrome Web Store へ upload する

リリースノートは GitHub の自動生成に任せ、ワークフローが終わってから、その先頭に「追加機能」の節を
足す（§5）。

## 1. バンプ種別を必ずユーザーに確認する

勝手に patch を選ばない。`AskUserQuestion` で次の 2 つを選択肢として聞く。

| 入力 | 選択肢 |
| --- | --- |
| `bump_type` | **patch**（バグ修正・依存更新のみ。ユーザー向けの機能変更なし）· **minor**（後方互換のある機能追加）· **major**（破壊的変更。拡張機能とバックエンドの互換が切れる場合を含む） |
| `publish` | 拡張機能を Chrome Web Store で公開するか。`false`（既定）ならアップロードだけ |

`release_note` は聞かず、渡さない。空なら GitHub が本文を自動生成するので、それに §5 で追記する。

聞かずに決めるのは次の 2 つだけ。

- 末尾の「非対話モード」（GitHub Actions の定期実行）。その節の規則で決める
- `maintenance` skill の最後の段階として呼ばれたとき。`maintenance` の「リリース」節で決めた値を使う

判断材料として、前回タグからの差分を見せてから聞くとよい。モノレポなので
1 回の `git log` で全体が見える。ディレクトリ別に見たいときは pathspec で絞る:

```bash
git fetch --tags origin
LATEST=$(git tag --list 'v*.*.*' | sort -V | tail -n1)
echo "latest tag: ${LATEST}"
git log --oneline "${LATEST}..origin/main"

# 何が変わったかをパッケージ別に
for d in backend extension frontend infra nginx; do
  echo "--- $d ---"
  git log --oneline "${LATEST}..origin/main" -- "$d"
done
```

## 2. 事前チェック

- `main` が緑であること、未マージの release blocker が無いこと
- リリースしたい変更が `main` に**すでにマージ済み**であること
  （ワークフローは `main` の最新をタグ付けする）

```bash
gh pr list -R d-party/d-party --state open
gh run list -R d-party/d-party --branch main --limit 10
```

## 3. 起動

ユーザーが選んだ値で `release.yml` を dispatch する:

```bash
gh workflow run release.yml -R d-party/d-party --ref main \
  -f bump_type=<patch|minor|major> \
  -f publish=<true|false>
```

起動直後は run が現れるまで数秒かかる。id を取って watch する:

```bash
sleep 8
RUN=$(gh run list -R d-party/d-party --workflow release.yml --limit 1 --json databaseId -q '.[0].databaseId')
gh run watch "$RUN" -R d-party/d-party --exit-status
```

`images` ジョブは 2 イメージ × 2 アーキテクチャを焼くので**数分以上かかる**。

## 4. 完了確認

```bash
git fetch --tags origin && git log --oneline origin/main -3
gh release view -R d-party/d-party --json tagName,name,assets

# 6 ファイルの version がタグと揃っていること
TAG=$(git tag --list 'v*.*.*' | sort -V | tail -n1)
git show "${TAG}:backend/pyproject.toml" | grep -m1 '^version'
for f in extension/package.json extension/public/manifest.json frontend/package.json packages/ui/package.json package.json; do
  echo -n "$f: "; git show "${TAG}:$f" | grep -m1 '"version"'
done
```

GHCR にイメージが上がり、amd64 と arm64 の両方があることも確認する（Raspberry Pi の配信元。
認証は要らない）:

```bash
for i in backend frontend; do
  echo "--- $i"; docker buildx imagetools inspect "ghcr.io/d-party/$i:${TAG}" | grep Platform | grep -v unknown
done
```

## 5. リリースノートに追記する

本文は GitHub の自動生成（`## What's Changed` の PR 一覧と `**Full Changelog**`）をそのまま残し、
その**先頭に「追加機能」の節を足す**。自動生成の本文は書き換えない・削らない。過去の Release が
手本（例: `gh release view v2.15.0 -R d-party/d-party`）。

```markdown
## 追加機能
- 作成から 48 時間を過ぎたルームは、参加者がいても自動で閉じるようにしました
- 運営向けの管理画面に、パスキーでログインできるようになりました

---

<自動生成の本文をそのまま>
```

書き方:

- 前回タグからの `feat` の PR（自動生成の一覧）とその差分から、**利用者か運営から見える具体的な
  機能**を 1 行ずつ書く。「〜しました」「〜できるようになりました」の文で、PR のタイトルや
  コードの名前（API のパス・コンポーネント名）ではなく、何ができるようになったかを書く
- 同じ機能の PR が複数ある（本体 → 追補 → 修正）なら 1 行にまとめる
- 開発者向け（CI · skill · Dev Container · Storybook）と、見た目の変わらない強化（CSP · 入力検証）は
  書かない。`fix` と依存更新も書かない
- 利用者の操作が要る変更（例: 更新時に Chrome で新しい権限の承認が必要）は、`feat` でなくても書く
- 機能の追加が無いときは 1 行だけ: `- 新機能の追加はありません（<何をした版かの要約>）`
  （例: `（PostgreSQL 18 への更新と依存関係の更新）`）

```bash
TAG=<タグ>
W=$(mktemp -d)
gh release view "$TAG" -R d-party/d-party --json body -q .body > "$W/release-body.md"
# 追記済みなら（再実行など）二重に足さない。0 のときだけ続ける
grep -c '^## 追加機能' "$W/release-body.md"
# $W/release-note.md に「## 追加機能 … ---」を書き、自動生成の本文を後ろに付ける
{ cat "$W/release-note.md"; echo; cat "$W/release-body.md"; } > "$W/release-final.md"
gh release edit "$TAG" -R d-party/d-party --notes-file "$W/release-final.md"
gh release view "$TAG" -R d-party/d-party --json body -q .body | grep -c -e '^## 追加機能' -e "^## What's Changed"   # 2
```

編集で `--latest` やタグには触れない（`gh release edit` に `--notes-file` 以外を渡さない）。
追記は version ジョブが Release を作った後ならいつでもできる（images / extension の完了を待つ間でもよい）。

## 6. 失敗したとき

- **`images` ジョブが `denied: permission_denied` で落ちる**
  → GHCR パッケージの書き込み許可が足りない。`ghcr.io/d-party/backend` と
    `ghcr.io/d-party/frontend` の
    **Package settings → Manage Actions access → Add repository** で
    `d-party/d-party` に **Write** を付ける（1 回だけの手作業）。
- **version ジョブは成功したが images / extension が落ちた**
  → タグと Release はすでに存在する。原因が一時的なもの（ランナー・レジストリ・
    ストアの障害）なら、その run を **Re-run failed jobs** で再実行する（version ジョブは
    再実行されず、同じタグで続きが走る）。`gh run rerun "$RUN" -R d-party/d-party --failed`
  → 修正にコードの変更が要るなら、修正を main にマージしてから新しいバージョンで
    リリースし直す。`release.yml` をもう一度 dispatch すると最新タグから次の版を計算するので、
    同じバージョンにはならない。タグは上書きしない。
- **Chrome Web Store で 400**
  → 同じバージョンを二重に上げている可能性。タグの最大値を確認する。
    レスポンスボディはログに出しているので `itemError[].error_code` を読む。
- **argocd-image-updater が新しいタグを拾わない**
  → GHCR のパッケージが public になっているか、`update-strategy: semver` の
    許容レンジを確認する。詳細は `infra/argocd/README.md`。

## 非対話モード（GitHub Actions の定期実行）

`.github/workflows/maintenance.yml` が週 1 回、Dependabot の処理の後にこの節の規則で
リリースを切る。実行するのは Claude ではなく `.github/scripts/weekly-release.sh`
（`actions: write` を持つジョブに、誰でも書ける PR や issue の本文を読む LLM を置かないため）。
この節はそのスクリプトの仕様。規則を変えるときはスクリプトも合わせて直す。
対話セッションではこの節は無視する。

### リリースするかどうか

前回タグ以降の commit のうち、`chore: release vX.Y.Z` と merge commit を除いた
「中身のある commit」を数える。

```bash
git fetch --tags origin
LATEST=$(git tag --list 'v*.*.*' | sort -V | tail -n1)
git log --no-merges --format='%h %s' "${LATEST}..origin/main" | grep -v '^[0-9a-f]* chore: release v'
```

- **0 件** → リリースしない。`$GITHUB_STEP_SUMMARY` に「変更なしのためスキップ」と書いて終わる。

### バンプ種別

上の commit の件名（Conventional Commits）と本文から決める。

| 条件 | 種別 |
| --- | --- |
| `!:`（例 `feat!:`）か本文に `BREAKING CHANGE` がある | **リリースしない**（下記の issue を立てる） |
| `feat` / `feat(...)` がある（同じ期間に `Revert` で打ち消されたものは数えない） | **minor** |
| それ以外（`fix` · `chore(deps)` · `ci` · `docs` · `refactor` など） | **patch** |

major は自動で選ばない。拡張機能とバックエンドの互換が切れうるので、人が判断する。

### そのほかの入力

- `publish` は **`false`**（Chrome Web Store にはアップロードのみ。公開は人が行う）
- `release_note` は**空**（GitHub の自動生成に任せる）。§5 の追記はしない（スクリプトは文章を
  書かない）。追記が要るなら、後から対話セッションで §5 を行う

### 事前チェックの読み替え

- Dependabot のマージは GITHUB_TOKEN で行われるので、**main への push で CI が起動しない**。
  「main が緑」は、前回タグ以降にマージされた PR それぞれの head commit の
  チェックがすべて成功していたことで確認する
  （`gh pr list -R d-party/d-party --state merged --search "merged:>=<前回タグの日付>"` →
  `gh pr view <N> --json statusCheckRollup`）。
- main で直近に走った run に失敗があり、その後の run で解消されていなければリリースしない
  （ワークフローごとの最新の run で見る。fork の PR の run は head branch が main でも数えない）。
- 開いている Dependabot PR は release blocker ではない。

### 止めるとき・失敗したとき

リリースしない判断をした場合（BREAKING / main が赤）と、`release.yml` の run が
失敗した場合は、`$GITHUB_STEP_SUMMARY` に理由を書き、issue を 1 本立てる。
同じタイトルの open な issue があればそこへコメントする（重複させない）。

```bash
gh issue list -R d-party/d-party --state open --search "in:title 週次リリース保留" --json number
gh issue create -R d-party/d-party --title "週次リリース保留: <理由の要約>" --body "<根拠・run の URL>"
```

### 監視

`gh run watch "$RUN" --exit-status` で完了を待ち、作られたタグと run の URL を
`$GITHUB_STEP_SUMMARY` に書く。
