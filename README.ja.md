# Bookmark Highlighter — 保存済みのものが、ページ上でひと目でわかる

<div align="center">

[![English](https://img.shields.io/badge/README-English-lightgrey?style=for-the-badge)](README.md)
[![日本語](https://img.shields.io/badge/README-日本語-2563eb?style=for-the-badge)](README.ja.md)

</div>

ページ上のタイルやリンクのうち、URL が**既存の**ブックマークに入っているものに印を付ける
Chrome 拡張機能です。YouTube はもちろん、どのサイトでも動きます。ブックマークが多すぎて、
保存済みのものをつい開き直してしまう人のためのツールです。

---

## なぜ作ったか

ブックマークがかなり多く、YouTube のフィードや話数・章の一覧ページでは、どれを保存済みか
いちいち開かないとわかりませんでした。それをページ自体に教えてほしかったのがきっかけです。
Chrome の MV3 拡張機能を作るのもこれが初めてでした。

- **MV3 サービスワーカーのライフサイクル** — ワーカーはいつでも終了しうるので、ブックマーク索引は
  頼り切る状態ではなく、必要なときに作り直すメモリ上のキャッシュとして扱う。
- **「同じ URL」の判定は設計の問題** — `youtu.be/X`・`/shorts/X`・`watch?v=X&t=42s` は同じ動画。
  `?utm_source=` はノイズだが `?id=7` は意味がある。
- **他人の DOM と共存する** — YouTube はタイル要素を使い回すので、印は必ず外せる形で付け、
  自分の DOM 書き込みで自分の監視を再発火させてはいけない。
- **拡張機能を本物の環境でテストする** — Playwright で未パッケージの拡張を読み込み、
  サービスワーカー経由でブックマークを作成し、偽の youtube.com をルーティングする。

---

## 主な機能

- **保存済みタイルが目立つ** — 動画や商品のタイルには色付きの枠と ★ バッジ（文言はオプションで変更可）、
  テキストリンクには薄い背景色と左に ★。ページのレイアウトは一切ずれません。
- **今あるブックマークをそのまま使用** — インポートもアカウントも別リストも不要。
- **YouTube に最適化** — `watch?v=`・`youtu.be`・ショート・ライブ・埋め込みなど、同じ動画の
  どの URL 形式も同一として扱います。チャンネルのブックマークで動画タイルに印が付くことはありません。
- **どのサイトでも動く** — `utm_*`・`fbclid`・`ref` などのトラッキング用パラメータ、`www.`、
  ハッシュ、末尾のスラッシュは比較時に無視します。
- **リアルタイム反映** — ブックマークするとリロードなしでページに反映。無限スクロールで
  後から読み込まれた項目にも印が付きます。
- **ジャンプバー** — ページ上の保存済み項目を「次へ」「前へ」で順にたどれる小さなフローティングバー。
  Ctrl+F の検索結果を移動する感覚で使えます。見た目はオプションで3種類（右下のピル・右上の検索バー風・
  右端の縦型）から選べ、オプションかポップアップでオフにできます。
- **ツールバーに件数表示** — アイコンのバッジに、現在のページにある保存済み項目の数を表示。
  サムネイルとそのタイトルのリンクは1件と数えます。
- **サイトごとのオン/オフ** — ポップアップから任意のサイトで一時停止でき、一覧はオプションで管理。
- **印の見た目をカスタマイズ** — 色（10色、または好きな色を自由に指定）・バッジの文字・
  枠線（細い・中くらい・太い、またはオフ）を、ライブプレビュー付きで設定。
- **カスタムサイトルール** — 正規表現（最初のキャプチャグループがコンテンツ ID）で任意のサイトに
  対応。「URL でテスト」機能付き。
- **すべてローカル** — 設定は `chrome.storage.local` のみ（同期しない）、ネットワーク通信なし、
  シークレットモードでも動作。

---

## 技術スタック

| 分野 | 採用技術 |
|---|---|
| プラットフォーム | [Chrome 拡張機能 Manifest V3](https://developer.chrome.com/docs/extensions/develop/migrate/what-is-mv3)（サービスワーカー + コンテンツスクリプト） |
| 言語 | 素の JavaScript — フレームワークなし、ビルド工程なし |
| ストレージ | `chrome.bookmarks`（読み取りのみ）+ `chrome.storage.local` |
| テスト | `node:test`（ユニット）+ [Playwright](https://playwright.dev/docs/chrome-extensions)（E2E） |
| ホスティング | ローカルのみ（未パッケージで読み込み。ウェブストア用 zip は `npm run zip`） |

---

## セットアップ

**前提条件:** Chrome 111 以上（または Chromium 系ブラウザ）。Node.js 22 以上と npm はテスト実行時のみ必要。

拡張機能のインストール:

0. コードを取得: `git clone https://github.com/minpyaythein/bookmark-highlighter.git`
   （または GitHub の **Code → Download ZIP** でダウンロードして解凍）。
1. `chrome://extensions` を開き、**デベロッパー モード**をオンにする。
2. **パッケージ化されていない拡張機能を読み込む**をクリックし、**`extension/`** フォルダを選ぶ（リポジトリのルートではない）。
3. ★ アイコンをピン留めし、ブックマーク済みのものへのリンクがあるページ（例: youtube.com）を開く。

シークレットモードで使うには: 拡張機能カード → **詳細** → **シークレット モードでの実行を許可する**。
コードを編集したら、拡張機能カードの再読み込みボタンを押してからタブを再読み込みします。

テストの実行:

```bash
npm install
npx playwright install chromium   # 初回のみブラウザをダウンロード
npm test                          # ユニットテスト（URL 正規化）
npm run test:e2e                  # ヘッドレス Chromium に拡張を読み込んで実行
```

その他のスクリプト: `npm run icons` でツールバーアイコンを再生成、`npm run zip` で
`extension/` を `bookmark-highlighter.zip` にまとめます。

---

## 仕組み

すべての URL は **site（サイト）** と **key（キー）** に変換され、両方が一致すれば同じ項目とみなします。

| URL | site | key |
|---|---|---|
| `https://youtu.be/dQw4w9WgXcQ?si=abc` | `youtube` | `youtube:dQw4w9WgXcQ` |
| `https://www.youtube.com/shorts/dQw4w9WgXcQ` | `youtube` | `youtube:dQw4w9WgXcQ` |
| `https://www.example.com/item/?utm_source=x&id=7#top` | `example.com` | `example.com/item?id=7` |
| `https://anistream.example/watch/night-shift-episode-12` + ルール `/watch/([a-z0-9-]+)-episode-\d+` | `anistream.example` | `id:night-shift` |

拡張機能はブックマークツリーを一度読み込んでサイト別の索引をメモリに保持し、各ページは
自分のサイトのキーだけを受け取ります。ブックマークが変わると索引を作り直し、開いているタブを更新します。
照合の対象は、そのページと**同じサイト**へのリンクです。

**完全一致のみ。** 印が付くのは、その話数・章そのものをブックマークしている場合だけです
（ポップアップの件数の下にもそう表示されます）。シリーズ系サイトで、ブックマークした作品の全話に
印を付けたい場合は、上の `night-shift` の例のように作品のスラッグを取り出すカスタムルールを追加してください。

---

## 関連ドキュメント

- `ARCHITECTURE.md` — 設計と「なぜ」の解説（英語）。
- `DEVELOPMENT_LOG.md` — 構築の経緯を日付付きで記録（英語）。
- `CLAUDE.md` — AI アシスタント向けのリポジトリ規約。
- `docs/superpowers/specs/2026-12-11-bookmark-highlighter-design.md` — 承認済みの仕様（英語）。
- `docs/superpowers/specs/2026-12-19-jump-bar-design.md` — ジャンプバーの設計（英語）。
- `docs/design/bookmark-highlighter-final.html` — UI デザイン（ブラウザで開く）。
