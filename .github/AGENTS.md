# AGENTS.md — CI / リリース

ワークフローはすべて `workflows/` に置く。`paths` フィルタで、触ったディレクトリの分だけが回る。

| ワークフロー | name | 内容 | paths |
| --- | --- | --- | --- |
| `backend-ci.yml` | `Backend / CI` | ruff · pytest · mypy · openapi（`openapi.json` の drift）· license-check | `backend/**` + 契約テストが読むファイル（拡張機能の `src/**/*.ts`（断りの理由を全ファイルから集める）· 拡張機能のテストの `fakeServer.mjs` · 統計の `Reactions.tsx` · `Effects.tsx` · ロビーの `lobby.ts` · タイマー画面の `timerClient.ts` · 常設ルームのアイコンの `roomIcons.tsx` · 視聴履歴の件数と最終更新日を書いたプライバシーポリシー（正本の `extension/PRIVACY.md` と公開サイトの `privacy/page.tsx`）） |
| `backend-build.yml` | `Backend / Build` | hadolint · build → dockle → `check --deploy`（本番の設定の検査。警告も落とす）→ migrate → 起動 → API 応答 | `backend/**` `.dockleignore`（dockle が読む） |
| `frontend-ci.yml` | `Frontend / CI` | 生成物の drift · typecheck · lint · 整形（`oxfmt --check`）· license-check | `frontend/**` `packages/**` `backend/openapi.json` `oxlint.base.ts`（lint の共通の規則）`.oxfmtrc.jsonc`（整形の設定）+ workspace 設定 |
| `frontend-build.yml` | `Frontend / Build` | next build · storybook · イメージ build → 起動 → ページ疎通 · ロビーの DOM 契約（両サービスと probe） | 同上 + `.dockerignore`（ルートをコンテキストにして組む） |
| `extension-ci.yml` | `Extension / CI` | 生成物の drift · typecheck · lint · 整形（`oxfmt --check`）· test（再生の同期。`node --test`）· license-check | `extension/**` `packages/**` `backend/openapi.json` `backend/streamer/testdata/**`（backend と共有する入出力例）`oxlint.base.ts`（lint の共通の規則）`.oxfmtrc.jsonc`（整形の設定）+ workspace 設定 |
| `extension-build.yml` | `Extension / Build` | build:prod（manifest と `chrome.scripting` の参照先の実在確認。`scripts/verify-extension-bundle.mjs`）· zip · storybook | `extension/**` `packages/**` `backend/openapi.json` + workspace 設定 |
| `infra-ci.yml` | `Infra / CI` | helm lint · helm template · バックアップの chart（値が欠けたら止まる · 本体の chart との約束。`infra/scripts/backup-chart-test.sh`）· 本番の nginx.conf の `nginx -t` | `infra/**` |
| `backup-ci.yml` | `Backup / CI` | バックアップから戻せること（compose の backup profile · rustfs。`infra/scripts/backup-restore-test.sh`） | `infra/helm/d-party-backup/files/**` · `infra/scripts/backup-restore-test.sh` · `backend/**`（migrate に使う）· `compose.yml` · `compose.override.yml` · `.env.global` · `.env.dev` |
| `nginx-ci.yml` | `WebServer / CI` | dev の nginx の `nginx -t`（compose と同じく `nginx/` を丸ごと載せ、`nginx.conf` · `mime.types` · テンプレートをまとめて検査） | `nginx/**` |
| `repo-ci.yml` | `Repo / CI` | actionlint · shellcheck · yamllint · zizmor（ワークフローの安全性）· gitleaks（チェックアウトしたコミットから辿れる履歴の全体）· CodeQL | 全体 |
| `repo-badge.yml` | `Repo / Badge` | PR が触ったパスからラベル `Backend` `Frontend` `Extension` `Infra` を付け外しする（対応表は `labeler.yml`） | PR 全体 |
| `storybook-deploy.yml` | `Storybook / Deploy` | 両 Storybook を GitHub Pages の `/extension/` `/frontend/` へ | main のみ |
| `release.yml` | `Release` | 統一リリース | 手動 |

- `name` は `<Scope> / <Kind>`。`CI` は lint・型・テスト、`Build` は出荷物が組み上がって動くか。
- actionlint は reviewdog の `fail_level: any` で、指摘があれば失敗させる（既定の `none` は成功扱いになる）。
- `uses:` はコミット SHA で固定し、版をコメントに書く（`uses: actions/checkout@<40 桁の SHA>  # v7.0.1`）。
  タグ（`@v7`）は後から別のコミットへ付け替えられる。Dependabot は SHA とコメントをまとめて上げる。
  action を足すときは、リリースのタグが指すコミットを `git ls-remote --tags https://github.com/<owner>/<repo>`
  で引く（注釈付きタグは `^{}` の行がコミット）。
- zizmor は `ZIZMOR_IMAGE` の版のイメージを `docker run` し、指摘が 1 件でもあれば重さを問わず失敗させる。
  SHA で固定していない `uses` · `run` への `${{ }}` の展開 · 過剰な権限などを見て、`GH_TOKEN` があれば
  GitHub の API にも当てる（固定した SHA がその action のリポジトリに実在するか · コメントの版と合っているか ·
  既知の脆弱性のある版か）。指摘は直すのが原則。基準を変えるときはルートの `zizmor.yml` に、その場で外すときは
  `# zizmor: ignore[<規則>]` のコメントに、理由を添えて書く。
- `run:` の中に `${{ }}` を書かない。値は `env:` で渡してシェルの変数として読む（式の展開はシェルが
  解釈する前に起きるので、値にコマンドを混ぜられる）。
- gitleaks は gitleaks-action（組織のリポジトリだとライセンスキーが要る）を使わず、`GITLEAKS_IMAGE` の版の
  イメージを `docker run` する。秘密ではないと確かめた値は、ルートの `.gitleaks.toml` に値そのものを足して許す
  （ファイルやルールごとは外さない）。本物の鍵が引っかかったら、許す前に鍵を失効させる。
- CI と Dependabot の対象ブランチは `main`。
- 依存のコード（`pnpm install` · `uv sync` の後の build · test · start）を動かすジョブには書き込み権限を
  渡さない（`permissions: contents: read`、checkout は `persist-credentials: false`）。投稿やマージが要るなら、
  依存を動かさない別ジョブに分けて結果を artifact で渡す（例: `backend-ci.yml` の `coverage`、
  `release.yml` の `extension-publish`）。
- 書き込み権限を持つジョブに、PR や issue の本文のような誰でも書けるテキストを読む LLM を置かない。
- ワークフローから呼ぶシェルスクリプトは `scripts/` に置く。

## キャッシュ

キーはロックファイルのハッシュ。ロックファイルが変わったら作り直す。

| 対象 | 仕組み | キー |
| --- | --- | --- |
| pnpm ストア | `setup-node` の `cache: pnpm` | `pnpm-lock.yaml` |
| uv | `setup-uv` の `enable-cache` | `backend/uv.lock` |
| `.turbo` | `actions/cache` | `turbo-<os>-<workflow>-<job>-<lock hash>-<sha>` |
| `frontend/.next/cache` | `actions/cache` | `next-<os>-<lock hash>-<sha>` |

Actions のキャッシュは同じキーへ上書きできない。turbo のキーにワークフロー名とジョブ名を
入れているのは、ジョブ同士で取り合わないようにするため。

main のキャッシュは release.yml のビルドも復元する。main の権限で走り、未レビューの依存の
コードを動かすジョブを足すなら `cache-mode: read` にして、キャッシュを書き換えられないようにする。
キャッシュを使わない書き込み権限のジョブは `cache-mode: none`（`backend-ci.yml` の `coverage`）。
`cache-mode` をこの版の actionlint はまだ知らないので、`actionlint.yaml` でその指摘だけ外している。

## リリース（`release.yml`）

1. 最新タグ `vX.Y.Z` と `bump_type` から次の版を決める。
2. `backend/pyproject.toml` · `extension/package.json` · `extension/public/manifest.json` ·
   `frontend/package.json` · `packages/ui/package.json` · ルートの `package.json` を書き換えて
   main へコミットし、タグと GitHub Release を作る。
3. backend / frontend を amd64・arm64 のネイティブランナーで並列ビルドし、ダイジェストだけを
   push する。`manifest` ジョブが `imagetools create` で 1 つのタグ
   （`ghcr.io/d-party/{backend,frontend}:vX.Y.Z`）にまとめる。k3s では argocd-image-updater が拾う。
4. 拡張機能の zip を Release に添付し、Chrome Web Store へ upload する（`publish` が true なら公開まで）。
   ビルド（`extension-build`）と公開（`extension-publish`）はジョブを分ける。Chrome Web Store の
   secrets と `contents: write` は、pnpm を動かさない `extension-publish` にだけ渡す。

## リポジトリ側で 1 度だけ要る設定

| 何 | どこ | 未設定だと |
| --- | --- | --- |
| Pages のソースを GitHub Actions にする | Settings → Pages（`gh api -X POST repos/<owner>/<repo>/pages -f build_type=workflow`） | `Storybook / Deploy` の deploy が 404 で落ちる |
| GHCR パッケージへの Write を許可する | `ghcr.io/d-party/{backend,frontend}` の Package settings → Manage Actions access | `Release` の images ジョブが denied で落ちる |
| Private vulnerability reporting | Settings → Security（`gh api -X PUT repos/<owner>/<repo>/private-vulnerability-reporting`） | `SECURITY.md` の報告先が使えない |
