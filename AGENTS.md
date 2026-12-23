# AGENTS.md — d-party

dアニメストア・DMM TV での「同時視聴」サービスの monorepo。各ディレクトリの詳細はそこにある
`AGENTS.md` を読むこと。

| パス | 中身 | スタック |
| --- | --- | --- |
| `backend/` | Django バックエンド | Python 3.15 · Django 6 · Channels · DRF · PostgreSQL 19 · Redis 8 |
| `extension/` | ブラウザ拡張機能 | Manifest V3 · TypeScript · React 19 · rspack · Tailwind CSS v4 |
| `frontend/` | 公開サイト | Next.js 16 · React 19 · TypeScript · Tailwind CSS v4 |
| `packages/ui/` | 共有 shadcn/ui プリミティブ | TypeScript · Radix · Tailwind CSS v4 |
| `infra/` | k3s (Raspberry Pi) デプロイ | Helm · Argo CD |
| `loadtest/` | WebSocket 負荷試験 | k6 |
| `.github/` | CI / リリース | GitHub Actions |

```
拡張機能 (dアニメストア / DMM TV のページに content script を注入)
        │  WebSocket (wss://d-party.net)
        ▼
Nginx ──▶ Django (gunicorn + uvicorn-worker / dev は uvicorn --reload)
        ├─ REST API (DRF)      : /api/*
        ├─ WebSocket (Channels): /anime-store/party/ · /dmm-tv/party/
        └─ 管理画面 (Unfold)   : /admin/*
      ──▶ Next.js              : それ以外の公開ページ
Django ──▶ PostgreSQL（永続化） / Redis（Channels レイヤ · 在室情報）
```

同期コア（WebSocket プロトコル・consumer の同期処理・stats・grace 削除、拡張側の
`RoomSession` / `SyncEngine` / `PartyWebSocketClient` / `protocol`）はサービス非依存で共有する。サービス固有
なのはプレイヤー駆動 DOM（`PlayerController`）・一覧/詳細ページへのアイコン注入・lobby URL の
解決だけ。backend のルームと集計は全サービス共通のテーブル（`service` 列で分ける。作品の指定は
`meta` の JSON）に持ち、WebSocket のエンドポイント（`anime-store/party/` · `dmm-tv/party/`）だけを
サービスで分けて、パラメータ化した consumer でロジックを共有する。

再生の同期の基準は、サーバーが Redis に持つ**再生状態（タイムライン）**（`rev` · 話 · 位置 · 再生 / 停止 ·
速度 · 基準の時刻）。操作はサーバーがこの状態へ当て、状態が変わったときだけ配る。拡張機能は、届いた
操作をなぞるのではなく、手元のプレイヤーをこの状態へ合わせ続ける。規則は `backend/AGENTS.md` と
`extension/AGENTS.md` の「再生の同期」。

負荷の本質は**ブロードキャスト増幅**。1 ルーム N 人で 1 人の操作が N-1 接続へ配信される。
状態を変えない操作（当てた操作の反響）を配らないのは、このため。
計測基盤（Prometheus など）は持っていない。

## 公開インターフェース

次は拡張機能・フロント・backend の間の契約。片側だけ変えないこと。

- WebSocket プロトコル: `backend/streamer/format.py` ⇔ `extension/src/domain/protocol.ts`
  （再生状態の規則と閾値は `backend/streamer/playback.py` ⇔ `extension/src/domain/playback.ts` ·
  `extension/tests/sync/fakeServer.mjs`。入出力例 `backend/streamer/testdata/playback_cases.json` を両側のテストが読む）
- REST API: `backend/api/` → `backend/openapi.json`（drf-spectacular が出力）→
  `{extension,frontend}/src/infrastructure/api/generated/`（orval が生成）。手で書かない。
- 常設ルーム: 共有 URL は同じ `/room?code=` で、コードの長さで見分ける（ルーム 11 文字 · 常設ルーム 12 文字。
  `backend/streamer/codes.py` ⇔ `extension/src/domain/fixedRooms.ts` ⇔ `frontend/src/infrastructure/lobby.ts`）。
  オーナーの鍵の形（32 バイトの base64url）と `X-Owner-Key` ヘッダー、名前の規則（1〜30 文字 · 制御文字 · 書式文字 · 組の無いサロゲートなし）も両側で揃える。
  アイコンは react-icons のキーで、選べる一覧は `packages/ui/src/roomIcons.tsx` の 1 か所（拡張機能と frontend が読み、
  backend は形だけを確かめる。既定の `FaCouch` は backend の `DEFAULT_FIXED_ROOM_ICON` と揃える）。
  画面での呼び名は「常設ルーム」で、コード · API · 保存のキーは fixed room（`fixed_rooms` · `/fixed-rooms` ·
  `fixed_room_owner_key`）のまま
- ロビーの DOM 契約: `frontend` の `.chrome_extension_field` ⇔ `extension` の `content-version`
  （コードで開く `/room?code=<code>` と、id で開く `/anime-store/lobby/*` · `/dmm-tv/lobby/*`。判定は
  `"true"` / `"false"` / `"disabled"`、v3.0.0 からの目印 `data-extension-version`。確認ページ
  `/anime-store/lobby/probe` も含む。id で開くロビーは、共有済みの URL と `/room` で動かない版の
  拡張機能のために残す。パスも OGP も変えない）

### REST API の型連携

レスポンスの形は `backend/api/serializers.py` に宣言し、view に `@extend_schema` で結び付ける。
view や serializer を変えたら次の 2 つを走らせ、生成物もコミットする（CI が差分を検出して落とす）。

```bash
# settings が env を要求するので、コンテナの中で走らせる
docker compose exec django python manage.py spectacular --format openapi-json --file openapi.json --validate --fail-on-warn
pnpm run api:generate
```

## docker compose（ルート）

```
compose.yml            nginx · django · frontend · postgres · redis（backup profile: rustfs とバックアップのスクリプト）
compose.override.yml   dev（既定。frontend は pnpm dev）
compose.loadtest.yml   k6（loadtest profile）
.env.global            全サービス共通の env
.env.dev               開発環境の env（DEBUG / MY_DOMAIN / backup profile の開発用の鍵）
nginx/                 nginx の設定
postgres/              dev の PostgreSQL のデータ置き場（data19/。git には入れない）
```

- frontend のビルドコンテキストはルート（`dockerfile: frontend/Dockerfile`）。
  ロックファイルがルートにあり、`frontend/` 単体では `--frozen-lockfile` を満たせない。
- compose は開発用。本番は k3s（`infra/`）で動かす。リポジトリにある `SECRET_KEY` /
  `POSTGRES_PASSWORD` は開発用の値。

開発環境は skill `develop`（`.claude/skills/develop/scripts/dev.sh up`）で起動する。pnpm install ·
compose の起動 · migrate · collectstatic · 拡張機能の watch ビルド · Storybook の起動までを行い、各部が応答することを
確かめる。worktree からも起動できるが、`container_name` が固定なのでスタックは同時に 1 つだけ。
DB（`postgres/data19`）はチェックアウトごとに分かれる。

| URL | 内容 |
| --- | --- |
| `http://localhost` | アプリ（Nginx 経由） |
| `http://localhost:8000/admin/` | 管理画面 |

DB は VS Code の SQLTools（接続は定義済み）、Redis は Redis for VS Code
（初回だけ `127.0.0.1:6379` を登録）で見る。

## pnpm workspace

パッケージは `extension/`（`d-party-chrome-extension`）・`frontend/`（`d-party-frontend`）・
`packages/ui/`（`@d-party/ui`）の 3 つ。`--filter` はディレクトリ名ではなくパッケージ名で指す。

- **依存はルートで入れる。** パッケージ内で `pnpm install` しない。追加は
  `pnpm --filter <pkg> add <dep>`。ロックファイルはルートの `pnpm-lock.yaml` 1 本。
- pnpm は `packageManager` で 12 系にピン留め。ビルドスクリプトの許可は
  `pnpm-workspace.yaml` の `allowBuilds`（廃止されたキーを書くと pnpm がエラーにする）。
- `minimumReleaseAge` は 1 日（`pnpm-workspace.yaml` に明示。pnpm の既定と同じ）。Dependabot の
  `cooldown`（`.github/dependabot.yml`。全 ecosystem で 1 日）と揃えている。外さない。
  1 日より新しい版を入れるのはセキュリティ修正のときだけで、`minimumReleaseAgeExclude` に
  `name@version` でその版だけを足す。
- corepack は使わない。Dev Container の node feature が pnpm を入れ、pnpm 自身が
  ピンの版に差し替える。
- `turbo.json` の `agentGuidance: false` を外さない。外すと turbo がこのファイルへ
  英語のブロックを書き足し続ける。
- lint は oxlint、整形は oxfmt（ESLint · Prettier は使わない）。どちらも既定のまま使い、前のツールに合わせる設定は
  入れない。
  - lint の規則は oxlint の既定（`correctness` のカテゴリ）に、react（frontend は nextjs も）のプラグインを足したもの。
    既定ではどれも警告なので、`pnpm run lint` は `--deny-warnings` で警告でも落とす。共通の設定はルートの
    `oxlint.base.ts`、層の境界（`no-restricted-imports`）は各パッケージの `oxlint.config.ts`。誤検出は、理由を書いた
    `oxlint-disable` でその場だけ止める。
  - 整形は oxfmt の既定（幅 100 · package.json のキーの並べ替え）。ルートの `.oxfmtrc.jsonc` には整形しないものだけを
    書く（各パッケージで走らせても上へたどって読む）。
  - CI は lint と整形（`pnpm run format:check`）を見る。整形で落ちたら `pnpm run format` で書き戻す。
- `typecheck` · `lint` · `build` 系は `^transit` に依存させる。`transit` はスクリプトを持たない
  タスクで、依存する workspace パッケージ（`@d-party/ui`）のファイルを消費側のハッシュに入れる。
  外すと `packages/ui` だけを変えた PR で、frontend · 拡張機能の検査が CI のキャッシュヒットで素通りする。

```bash
pnpm install
pnpm run api:generate && pnpm run typecheck && pnpm run lint && pnpm run build
pnpm --filter d-party-frontend run build
turbo run lint typecheck build --filter='...[origin/main]'
```

## Python

- 仮想環境は `backend/.venv` の 1 つだけ（`postCreateCommand` の `uv sync` が作る）。
  他の場所に `.venv` を作らない。backend 以外で Python ツールが要るなら `uvx` で使い捨てにする。
- ruff はグローバルに入れず `uv run ruff` を使う（`uv.lock` のピンと CI を揃えるため）。

## 開発フロー

GitHub Flow。`main` から `feature/*` · `fix/*` · `chore/*` · `docs/*` のブランチを切り、
PR でマージする。backend・frontend・拡張機能にまたがる変更も 1 本の PR にする。
詳細は [CONTRIBUTING.md](CONTRIBUTING.md)。

PR は skill `open-pull-request` の手順で作る（Dependabot · 保守 · リリースの PR はそれぞれのスキル）。大枠は次のとおり。

1. コミットした状態で、触った区分の `gates.sh` を回す（画面が変わるなら撮る）。
2. 本文はテンプレートの節で、本文だけで判断できるように書く（理由 · 本番への影響 · 出す順番 · 確認の結論 ·
   確かめていないこと）。
3. 証跡は PR のアーティファクト（pull request artifacts）に上げ、本文からリンクする。画面が変わるなら
   「スクリーンショット」、コードを変えたなら「検証レポート」、公開インターフェースを変えたなら「契約の変更」。
   証跡のために撮った画像はコミットしない。

## monorepo の約束

1. CI のワークフローはルートの `.github/workflows/` にしか置けない。
2. プロジェクトの README と LICENSE はルートに 1 本だけ。設計とコードの約束は各ディレクトリの `AGENTS.md` に書く。
   運用の手順書（`infra/` · `infra/argocd/` · `infra/platform/` · `loadtest/` の `README.md`）は例外で、
   その場に README として置いてよい。
3. バージョンは全パッケージで揃える。`Release` ワークフローが一括で書き換えるので手で上げない。
4. ルートから走るツールの設定はルートに置く（`.yamllint` · `.dockleignore` · `.pre-commit-config.yaml` · `.gitleaks.toml` · `zizmor.yml`）。

## ローカルで CI を再現する

CI と同じ検査は `.claude/skills/maintenance/scripts/gates.sh` がまとめて回し、結果を表で出す
（backend のダミー env と postgres の起動も持つ）。区分を渡すとそれだけを回す。

```bash
.claude/skills/maintenance/scripts/gates.sh               # 全区分（約 15 分）
.claude/skills/maintenance/scripts/gates.sh backend web   # 区分: backend web bundle smoke compose backup nginx infra repo docker
pre-commit run --all-files
act pull_request -W .github/workflows/frontend-ci.yml     # ワークフローそのものを動かす
```

## 画面の確認とスクリーンショット

Dev Container にはヘッドレスの Chromium と WebKit が入っている（ルートの devDependency `playwright` と、
`postCreateCommand` の `playwright install`）。画面を変えたら実際に描画して確かめる。

```bash
# 撮った画像はリポジトリの外（W=scratchpad などの作業用ディレクトリ）に置く
pnpm exec playwright screenshot --viewport-size=1280,720 http://localhost/ "$W/out.png"
# スマホ表示は端末を指定して撮る。iPhone は WebKit（Safari と同じエンジン）、Android は Chromium で
pnpm exec playwright screenshot -b webkit --device "iPhone 15" --color-scheme dark http://localhost/ "$W/out.png"
pnpm exec playwright screenshot --device "Pixel 7" --color-scheme dark http://localhost/ "$W/out.png"
# 拡張機能のサイドバーなどは Storybook から撮る。dev.sh up が拡張機能を :6006、frontend を :6007 で動かす
pnpm exec playwright screenshot 'http://localhost:6006/iframe.html?id=<story-id>&viewMode=story' "$W/out.png"
# 開発環境を起動していないときは、静的ビルドを配信して撮る
pnpm --filter d-party-chrome-extension run build-storybook
python3 -m http.server 6006 -d extension/storybook-static
```

hover やクリックが要るときは `import { chromium } from "playwright"`（WebKit なら `webkit`）の
スクリプトで操作する。

WebKit で撮れるのは Linux 版の WebKit で、iOS Safari そのものではない。描画の合成（GPU のレイヤー）や
タッチ操作、フォントは iOS と違うので、`background-clip: text` や `backdrop-filter` を動かしたときの
崩れのように iOS の実機でしか出ない不具合は、ここで写らなくても直ったとは言えない。実機で確かめる。

撮った画像は PR のアーティファクト「スクリーンショット」に上げ、要の画像は本文にも貼る（skill `open-pull-request`）。
以前の置き場だった `pr-screenshots` ブランチは廃止した（画像は各 PR のアーティファクトへ移し、本文の URL も差し替えた）。

外部サイトは bot 検出でブロックされることがある。調べものは WebSearch / WebFetch を使い、
ブラウザでの確認は localhost に絞る。
