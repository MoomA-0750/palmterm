# 引き継ぎ（今の状態）

更新: 2026-12-05

## 目的
画面の日本語を共通の決まり（~/.codex/AGENTS.md「アプリの画面の日本語（UI の文言）」）にそろえる（本人の依頼）。

## どこまでできたか
- Web の辞書（web/src/i18n.ts）・index.html の初期値・画面に出る Go のサーバーの応答・ログイン画面・通知・CLI のヘルプの「版」を見直して直した。前後の一覧は `docs/ui-wording-review.md`、理由は `docs/decisions.md`「2026-12-05 画面の文言を…」
- SPEC.md・README.ja.md・README.md の画面の言葉（「使用」「追加」「アップロード」「バージョン」「完了しました」「削除しますか？」）も合わせた
- go test・単体 172 件は通過。通しのテスト（e2e）の結果は下の「注意」
- push はしていない（夜間モード。朝以降も温める指示）。版は上げていないので appshelf へは載せていない

## 残り・次にやること
- push（本人の了承のあと）
- 前からの残り: 課題 0038 の main への取り込み（`task-loop merge`）と実機での確認

## 本人の判断待ち
- なし（文言は仮決定。戻すときはこの commit を revert）

## 注意
- 言語は設定ファイルの language で選ぶ作りで、共通の決まり「OS・ブラウザの言語に従う」とは違う（今回は文言だけを直し、ここは触っていない）
- 通しのテストは終わるまで何も出力しないので、bgguard で包むときは `--stall` を長め（1400 秒など）にする
- README 用の撮影スクリプト `web/scripts/screenshot.mjs` は、もう無い `-token` フラグを使っていて動かない（未対応）

## 資料の場所
- 文言の前後の一覧: `docs/ui-wording-review.md`
- 課題 0038: `tasks/0038-first-attach-thumbnail.md`（tasks ブランチ側が最新）
