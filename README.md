# 領収書スキャナ → Excel

領収書を**写真・動画で撮るだけ**で、確定申告・税理士提出に必要な項目（日付／支払先／勘定科目／金額／消費税／税率）に自動振り分けし、**Excel(.xlsx)** で出力できる無料Webアプリです。

- 📷 写真撮影・複数枚アップロード・動画のコマ取り込みに対応
- 🧠 店名や品目のキーワードから**勘定科目を自動推定**（旅費交通費・会議費・消耗品費 など）
- ✏️ OCR結果を**表で確認・修正**してから出力
- 📄 確定申告・税理士提出向けの列構成で **Excel ダウンロード**
- 🔒 **OCR・解析・Excel生成はすべてブラウザ内で完結**。OCRエンジンも日本語データも同梱しており、実行時に外部サーバーへ一切接続しません
- 📱 **iPhone / iPad 対応**。カメラ撮影、Excelの共有シート保存（「ファイルに保存」）、ホーム画面に追加してアプリのように利用可能

## 技術構成（サーバー不要・完全静的）

| 役割 | 使用技術 |
|---|---|
| OCR（文字認識） | [Tesseract.js](https://tesseract.projectnaptha.com/)（日本語・ブラウザ内実行、`vendor/` に同梱） |
| Excel生成 | [SheetJS (xlsx)](https://sheetjs.com/)（`vendor/` に同梱） |
| UI | 素のHTML / CSS / JavaScript（ビルド不要） |
| 保存 | ブラウザの localStorage |

サーバーが不要なため、**静的ホスティングに置くだけで誰でも無料で公開**できます。利用者が増えてもサーバー費用はかかりません。

## セキュリティ・プライバシー

このアプリは、領収書という機微な情報を扱うため、以下の対策を施しています。

- **バックエンドなし** — サーバーが存在しないため、サーバー侵入・データベース漏洩・認証突破といった攻撃面そのものがありません。アカウントもパスワードも預かりません。
- **外部通信ゼロ（セルフホスト）** — OCRエンジン（Tesseract.js本体・ワーカー・WebAssemblyコア）、日本語学習データ、Excel生成ライブラリをすべて `vendor/` に同梱。外部CDNを使わないため、第三者コードの改ざんによる情報窃取（サプライチェーン攻撃）のリスクを排除しています。領収書の画像・文字・金額はどこにも送信されません。
- **CSP（Content Security Policy）** — `index.html` に厳格なCSPを設定し、`connect-src 'self'` で**自分のオリジン以外への通信を全面的にブロック**。万一どこかに外部送信のコードが紛れても、ブラウザが通信を拒否します。
- **XSS対策** — OCR結果や店名はHTMLとして解釈されない形（`textContent`）で表示し、スクリプト注入を防ぎます。
- **HTTPS** — GitHub Pages / Netlify / Vercel / Cloudflare Pages はいずれも標準でHTTPS配信です。

> ⚠️ 入力データはブラウザの localStorage に**平文**で保存されます（外部には出ません）。**共用パソコンでは使用後に「データを初期化」**で消去してください。
>
> （任意の追加対策）`frame-ancestors` はメタタグでは効かないため、クリックジャッキング対策まで行う場合はホスティング側で `Content-Security-Policy: frame-ancestors 'none'` ヘッダを追加してください。

## ローカルで動かす

OCRワーカー（Web Worker）は `file://` 直開きでは動かないため、簡易サーバー経由で開いてください。

```bash
cd receipt-to-excel
python3 -m http.server 8000
# ブラウザで http://localhost:8000 を開く
```

> 初回のOCR実行時のみ、同梱した日本語データとWebAssemblyコア（合計 約20MB強）の読み込みに数秒〜十数秒かかります。これらは**同梱ファイルからの読み込み**でありネットへの送信ではありません。一度読み込めばブラウザにキャッシュされます。

## 無料で公開する

このフォルダ（静的ファイル一式）をそのまま下記いずれかに置くだけです。

### GitHub Pages
```bash
cd receipt-to-excel
git init && git add -A && git commit -m "initial"
gh repo create receipt-to-excel --public --source=. --push
# GitHubのリポジトリ Settings → Pages → Branch: main / root を選んで保存
```
数分後 `https://<ユーザー名>.github.io/receipt-to-excel/` で公開されます。

### Netlify / Vercel / Cloudflare Pages
このフォルダをドラッグ&ドロップ（Netlify Drop）するか、リポジトリを連携するだけ。ビルド設定は不要（ビルドコマンド空欄・公開ディレクトリはこのフォルダ）。

## 使い方

1. **「写真を撮る / 選ぶ」** で領収書を取り込む（複数可）。動画は「動画から取り込む」→ ピントの合ったコマで一時停止 →「このコマを読み取る」。
2. 読み取り結果が表に出ます。**緑＝高信頼／黄＝要確認**。セルをクリックして修正、勘定科目はプルダウンで選び直せます。
3. **「Excel(.xlsx)でダウンロード」** で出力。

## 注意・精度について

- 無料のローカルOCR（Tesseract）を使用しているため、手書きや不鮮明な領収書では読み取り精度が落ちます。**必ず表で内容を確認・修正してから**出力してください。
- 勘定科目の自動推定はあくまで目安です。最終的な仕訳は税理士・税務署のルールに従ってください。
- 明るい場所で、領収書全体がまっすぐ大きく写るように撮影すると精度が上がります。

## 出力されるExcelの列

`日付 / 支払先 / 勘定科目 / 金額(税込) / うち消費税 / 税率 / 摘要`（最終行に合計）

## ファイル構成

```
receipt-to-excel/
├── index.html   画面（CSP設定を含む）
├── styles.css   スタイル
├── parser.js    領収書テキストの解析・勘定科目の振り分け
├── export.js    Excel出力
├── app.js       取り込み・OCR実行・表の制御
├── vendor/      同梱ライブラリ（外部CDNを使わない）
│   ├── tesseract.min.js / worker.min.js
│   ├── xlsx.full.min.js
│   ├── tesseract-core/  WebAssemblyコア
│   └── lang/jpn.traineddata.gz  日本語OCRデータ
└── README.md
```

## 規約・プライバシー

- 利用規約・免責事項・プライバシーポリシー・動作環境: [terms.html](terms.html)（アプリのフッターからも開けます）
- 本ツールは入力補助・参考用です。勘定科目・税額は自動推定のため、最終的な申告内容は税理士・税務署にご確認ください。
- 領収書データは外部送信されません（ブラウザ内処理のみ）。

## ライセンス

- 本アプリの自作コード（HTML / CSS / JavaScript）: **MIT License**（[LICENSE](LICENSE)）
- `vendor/` 配下に同梱するサードパーティ製ソフトウェア（Tesseract.js / tesseract.js-core / Tesseract 学習データ / SheetJS）: いずれも **Apache License 2.0**。全文と著作権表示は [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) を参照してください。
