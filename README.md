# 天命乃杜 記事分析ダッシュボード

> ⚠️ このリポジトリは閲覧用として公開しています。本体プロジェクトの独自素材は、別途許可がない限り複製・改変・再配布・クローンサイトへの利用を許諾していません。条件は本体リポジトリの [LICENSE](https://github.com/nden14800/tenmei-mori/blob/main/LICENSE) に準じます。第三者ライブラリ等には各ライセンスが優先します。

**「運勢・天命乃杜」の記事を分析・可視化するダッシュボード**

🔗 公開サイト: https://tenmei-mori-article-analysis-dashboard.pages.dev/
🔗 本体サイト: https://tenmei-mori.pages.dev/ （[nden14800/tenmei-mori](https://github.com/nden14800/tenmei-mori)）

---

## 📖 これは何？

本体サイト「運勢・天命乃杜」に掲載している社務所だより・神籤草子などの記事（162 件規模）を対象に、件数・分類・時系列などの切り口で分析し、チャートで可視化するダッシュボードです。

本体 `main` ブランチを正しいデータの基準とし、毎日自動同期して最新データに追随します。表示される数値・文章は同期時点の本体データに基づくため、本体の更新に合わせて変動します。

現在の意匠は本体 **Ver.5.0「紙面の杜」**（2026-12-20 公開）に合わせたデザインで、ダークモードにも対応しています。

## ✨ 主な内容

- **記事分析チャート** — ECharts による 49 チャートで、記事の推移・内訳などを可視化
- **本体データとの自動同期** — 本体 `main` の最新データを毎日取り込み、値と文章を最新状態に合わせて更新
- **ダークモード対応** — 本体 Ver.5.0「紙面の杜」の意匠に統一した表示
- **セキュリティヘッダ** — `_headers` で配信時のセキュリティヘッダを設定

## 🧩 構成

| パス | 内容 |
| --- | --- |
| `index.html` | ダッシュボード本体（単一ファイルの静的ページ） |
| `scripts/sync-tenmei-data.mjs` | 本体リポジトリから記事データを同期するスクリプト |
| `tests/` | データ同期・レスポンシブ・favicon 等の回帰テスト（監査テストは本体データに追随する動的な検証） |
| `_headers` | Cloudflare Pages 配信時のセキュリティヘッダ設定 |
| `favicon/` | favicon 一式 |
| `.github/workflows/sync-tenmei-data.yml` | 毎日の自動同期ワークフロー |
| `.github/workflows/responsive-regression.yml` | レスポンシブ回帰チェックのワークフロー |

ホスティングは Cloudflare Pages です。

## 🔄 同期の仕組み

- **基準データ**: 本体 [nden14800/tenmei-mori](https://github.com/nden14800/tenmei-mori) の `main` ブランチを正とします。
- **自動同期**: GitHub Actions（`sync-tenmei-data.yml`）が毎日、本体の関連データを `scripts/sync-tenmei-data.mjs` で取り込み、自動コミットします。
- **毎日更新**: 自動同期に加え、毎日の更新作業で本体の最新データ（新規記事・翻訳件数など）に値と文章まで追随させます。本体側に関連データの変更がなければ、更新は行いません。
- **検証**: `tests/` 配下の回帰テストで、同期データの整合性や表示の崩れをチェックします。監査テストは固定値ではなく本体データから動的に期待値を組み立てます。

## 🛠 開発・更新方法

静的サイトのため、ビルドは不要です。

1. `index.html` を編集します（意匠は本体 Ver.5.0「紙面の杜」に合わせ、ダークモードでも崩れないようにします）。
2. データに関わる変更は、本体 `main` の実データと突き合わせて確認します。推測の数値を書かないでください。
3. `tests/` 配下の回帰テストで同期・表示を確認します。
4. `main` へ push すると Cloudflare Pages へデプロイされます。

同期スクリプトやワークフローを変更する場合は、自動同期が止まらないよう、変更後に同期コミットが正常に入ることを確認してください。

## 🔗 関連リポジトリ・公開リソース

天命乃杜関連の公開リポジトリは、次の 3 件です。

- **本体** — [nden14800/tenmei-mori](https://github.com/nden14800/tenmei-mori) / https://tenmei-mori.pages.dev/
- **記事分析ダッシュボード（本リポジトリ）** — [nden14800/tenmei-mori-article-analysis-dashboard](https://github.com/nden14800/tenmei-mori-article-analysis-dashboard) / https://tenmei-mori-article-analysis-dashboard.pages.dev/
- **サービス状況（status）** — 独立したリポジトリではなく、本体リポジトリの `status/` 配下で管理しています。

## ⚖️ ライセンス

本体プロジェクトに準じ、本リポジトリは閲覧用公開です。独自素材の再利用条件は本体の [LICENSE](https://github.com/nden14800/tenmei-mori/blob/main/LICENSE) をご覧ください。ECharts などの第三者ライブラリには、それぞれのライセンスが優先します。

---

<sub>Built with ⛩️ by [@nden14800](https://github.com/nden14800)</sub>
