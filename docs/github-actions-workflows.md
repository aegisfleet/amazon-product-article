# GitHub Actions ワークフロー一覧・設計

本リポジトリ（`.github/workflows/`）の全16ワークフローの役割、日本語表示名、`run-name` の動的表示ルール、実行スケジュール（JST / UTC）、および連携フローをまとめる。

---

## 1. 全体連携フロー

```mermaid
flowchart TD
    subgraph Discovery["1. 調査対象の選定・プロンプト生成"]
        W1["商品探索・新規調査<br>(product-research.yml)"]
        W2["未カバーセール品調査<br>(investigate-uncovered-deals.yml)"]
        W3["読者リクエスト調査<br>(investigate-user-requests.yml)"]
        W4["今日のおすすめ選定調査<br>(investigate-recommendations.yml)"]
        W5["今日のおすすめ商品調査<br>(product-research-from-today-json.yml)"]
        W6["最古記事リフレッシュ調査<br>(maintenance.yml)"]
        W7["価格乖離商品の再調査<br>(investigate-price-discrepancy.yml)"]
        W8["スコア異常商品の再調査<br>(investigate-score-anomaly.yml)"]
    end

    subgraph Agy["2. AI調査実行 (self-hosted: e2-micro / agy)"]
        CLI["Antigravity CLI 調査 & PR作成"]
    end

    subgraph Publish["3. 検証・自動マージ・公開"]
        PR["PR検証・自動マージ<br>(pr-auto-merge.yml)"]
        Deploy["記事生成・デプロイ<br>(deploy-articles.yml)"]
        Pages["GitHub Pages"]
        IndexNow["IndexNow更新通知<br>(indexnow-notify.yml)"]
    end

    W1 & W2 & W3 & W5 & W6 & W7 & W8 --> CLI
    W4 --> CLI
    CLI --> PR
    PR -->|workflow_dispatch| Deploy
    PR -->|today.json変更時| W5
    Deploy --> Pages
    Pages -.->|定期バッチ通知| IndexNow
```

---

## 2. 全16ワークフロー一覧

### 2.1 新規調査・おすすめ選定

| ファイル名 | 日本語 `name` | トリガー / スケジュール (JST) | 処理概要 | ランナー |
|---|---|---|---|---|
| `product-research.yml` | **商品探索・新規調査** | 毎日 09:17 (`17 0 * * *` UTC) / 手動 | 指定カテゴリ（またはASIN）から未調査商品を検索し、最大5件をAntigravity CLIで調査してPRを作成する。 | `ubuntu-latest` → `self-hosted` |
| `investigate-uncovered-deals.yml` | **未カバーセール品調査** | 毎日 11:17 (`17 2 * * *` UTC) / 手動 | セール対象商品のうち記事が未作成のものを最大5件抽出し、最新データ取得後にAntigravity CLIで調査する。 | `ubuntu-latest` → `self-hosted` |
| `investigate-user-requests.yml` | **読者リクエスト調査** | 毎日 02:47 / 10:47 / 18:47 (`47 1,9,17 * * *` UTC) / 手動 | GAS APIから読者の調査リクエストを取得し（最大9件）、Antigravity CLIで調査後、GAS側のステータスを更新する。 | `ubuntu-latest` → `self-hosted` → `ubuntu-latest` |
| `investigate-recommendations.yml` | **今日のおすすめ選定調査** | 毎日 02:23 (`23 17 * * *` UTC) / 手動 | 最大10件のおすすめ候補からプロンプトを生成し、Antigravity CLIで「今日のおすすめ」(`today.json`) を更新するPRを作成する。 | `ubuntu-latest` → `self-hosted` |
| `product-research-from-today-json.yml` | **今日のおすすめ商品調査** | `data/recommendations/today.json` push / 手動（PRマージ連携） | `today.json` に含まれる未調査ASINを抽出し、最大5件をAntigravity CLIで調査する。 | `ubuntu-latest` → `self-hosted` |

### 2.2 既存記事の再調査・品質維持

| ファイル名 | 日本語 `name` | トリガー / スケジュール (JST) | 処理概要 | ランナー |
|---|---|---|---|---|
| `maintenance.yml` | **最古記事リフレッシュ調査** | 毎日 05:17 / 13:17 / 21:17 (`17 4,12,20 * * *` UTC) / 手動 | 最も調査日が古い既存商品を5件抽出し、最新情報で再調査する。 | `ubuntu-latest` → `self-hosted` |
| `investigate-price-discrepancy.yml` | **価格乖離商品の再調査** | 毎日 07:17 / 15:17 / 23:17 (`17 6,14,22 * * *` UTC) / 手動 | 価格乖離（未調査15% / 調査済30%閾値）がある商品を最大5件抽出し、再調査する。 | `ubuntu-latest` → `self-hosted` |
| `investigate-score-anomaly.yml` | **スコア異常商品の再調査** | 毎日 04:23 / 16:23 (`23 7,19 * * *` UTC) / 手動 | Gemini Decision 2 でスコア異常候補を検出し（キャッシュ利用）、最大5件を再調査する。 | `ubuntu-latest` → `self-hosted` |

### 2.3 検証・自動マージ・デプロイ・SEO

| ファイル名 | 日本語 `name` | トリガー / スケジュール (JST) | 処理概要 | 権限 (`permissions`) |
|---|---|---|---|---|
| `pr-auto-merge.yml` | **PR検証・自動マージ** | PR (`opened` / `synchronize` / `reopened` / `ready_for_review`、`aegisfleet` のみ) | 変更された調査JSONから記事生成シミュレーション・Hugoビルド検証を行い、自動マージ後に `deploy-articles.yml`（および `today.json` 変更時は `product-research-from-today-json.yml`）をトリガーする。 | `contents/pull-requests/actions: write` |
| `deploy-articles.yml` | **記事生成・デプロイ** | `main` へのpush（`data/**`, `layouts/**`, `static/**`, `content/**`, `config.toml`, `src/**`, `package.json`, `pnpm-lock.yaml`）/ 手動（PRマージ連携） | カテゴリ分類・キャッシュ更新・記事生成・`prebuild:hugo`・Hugoビルド・Sudachi形態素生成を行い、GitHub Pagesへデプロイする。 | `contents/pages/id-token: write` |
| `indexnow-notify.yml` | **IndexNow更新通知** | 毎日 09:00 / 21:00 (`0 0,12 * * *` UTC) / 手動 | 直近更新された記事URL（デフォルト過去13時間分）を抽出し、IndexNowへ一括通知する。 | `contents: read` |

### 2.4 保守・CI・セキュリティ検査

| ファイル名 | 日本語 `name` | トリガー / スケジュール (JST) | 処理概要 | 権限 (`permissions`) |
|---|---|---|---|---|
| `update-cache-order.yml` | **キャッシュ整列・在庫切れ整理** | 毎日 19:00 (`0 10 * * *` UTC) / 手動 | 廃止・90日在庫切れ商品を整理（`prune:dead`）し、商品キャッシュをステータス順に整列して `main` へコミットする。 | `contents: write` |
| `build-and-test.yml` | **ビルド・テスト検証** | `main` push / PR / 手動（コード・設定・テンプレート変更時） | ESLint、TypeScriptビルド、Jestカバレッジテスト、Hugoビルドを検証する。 | `contents: read` |
| `biome.yml` | **Biomeチェック・自動修正** | `main` 向けPR（`src/**/*.ts`, `brandgroups.json`, `taxonomy-v2.json` 等、Dependabot除く） | `biome check --write .` を実行し、自動修正差分があればPRブランチへコミット・プッシュする。 | `contents: write` |
| `shellcheck.yml` | **ShellCheck静的解析** | `main` push / PR / 手動（`.github/workflows/scripts/**`, `**/*.sh` 変更時） | `.github/workflows/scripts/*.sh` に `shellcheck` を実行する。 | `contents: read` |
| `zizmor.yml` | **Zizmorセキュリティ検査** | `main` push / PR（`.github/workflows/**` 変更時） | GitHub Actionsワークフロー定義のセキュリティ脆弱性（権限過剰・テンプレートインジェクション等）を静的検査する。 | `security-events: write`, `contents: read` |

---

## 3. 実行一覧の見やすさ（`run-name` 設計）

GitHub Actions の実行一覧画面（`Actions` タブ）で同じワークフロー名が並ばないよう、全ワークフローに動的な `run-name` を設定している。

| トリガー種別 | 表示パターン例 |
|---|---|
| `schedule`（定時） | `最古記事リフレッシュ調査 (定時・5件)` |
| `workflow_dispatch`（手動・入力あり） | `商品探索・新規調査 (カテゴリ: electronics, 最大10件)`<br>`商品探索・新規調査 (ASIN指定: B0XXXXXX)`<br>`商品探索・新規調査 (手動・URL指定)`<br>`商品探索・新規調査 (手動・複数ASIN指定)`<br>`読者リクエスト調査 (手動・最大3件)`<br>`IndexNow更新通知 (手動・過去24時間・ドライラン)` |
| `workflow_dispatch`（手動/連携） | `記事生成・デプロイ (手動/PR連携)` |
| `pull_request` | `PR検証・自動マージ (#123: feat: ...)`<br>`ビルド・テスト検証 (PR #123: feat: ...)` |
| `push` | `記事生成・デプロイ (push: main)` |

### 3.1 新規ワークフロー追加時のルール

1. **`name:` は日本語にする**: カテゴリが判別しやすい簡潔な名称を付ける。
2. **`run-name:` を必ず定義する**: トリガー（定時 / 手動 / PR / push）と主要パラメータ（PR番号・タイトル、件数、カテゴリ等）を含め、一覧上で実行内容を識別できるようにする。
3. **セキュリティ（Zizmor対策）**: ユーザー入力値やPRタイトル等は `run:` シェルスクリプト内で直接展開せず、`env:` 経由で渡す（`run-name:` はシェル実行されないため表示用途に限定して使用可能）。
4. **本ドキュメントを同期する**: ワークフローの追加・削除・スケジュール変更時は本ファイルと `docs/article-automation-system.md` をあわせて更新する。
