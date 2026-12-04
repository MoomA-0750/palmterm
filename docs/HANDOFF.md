# 引き継ぎ（今の状態）

更新: 2026-12-05

## 目的
画面の日本語を共通の決まり（~/.codex/AGENTS.md「アプリの画面の日本語（UI の文言）」）にそろえる（本人の依頼）。

## どこまでできたか
- Web の辞書（web/src/i18n.ts）・index.html の初期値・画面に出る Go のサーバーの応答・ログイン画面・通知・CLI のヘルプの「版」を見直して直した。前後の一覧は `docs/ui-wording-review.md`、理由は `docs/decisions.md`「2026-12-05 画面の文言を…」
- SPEC.md・README.ja.md・README.md の画面の言葉（「使用」「追加」「アップロード」「バージョン」「完了しました」「削除しますか？」）も合わせた
- 試験はすべて通過: go test（手元）、単体 172 件・通し 50 件（claude-lab の VM。手元は負荷平均 40〜80 で、時間に頼る通しのテストが連鎖して落ちたため）
- push はしていない（夜間モード。朝以降も温める指示）。版は上げていないので appshelf へは載せていない

## 残り・次にやること
- push（本人の了承のあと）
- 前からの残り: 課題 0038 の main への取り込み（`task-loop merge`）と実機での確認

## 本人の判断待ち
- なし（文言は仮決定。戻すときはこの commit を revert）

## 注意
- claude-lab の build の型には Go・Node・tmux・chromium が無い。VM で回すときは、Go 1.26 と Node 24 を公式から落とし、apt で tmux・ffmpeg・chromium を入れる（VM では TestHistoryAndPaneState がプロンプトの違いで落ちるので、Go の試験は手元で）
- 文言を変えたあと、画面を撮っての見た目の確認はしていない（長くなったのは「アップロード」「バージョン」「使用」など。ボタンの幅は足りるとみた）
- 言語は設定ファイルの language で選ぶ作りで、共通の決まり「OS・ブラウザの言語に従う」とは違う（今回は文言だけを直し、ここは触っていない）
- 通しのテストは終わるまで何も出力しないので、bgguard で包むときは `--stall` を長め（1400 秒など）にする
- README 用の撮影スクリプト `web/scripts/screenshot.mjs` は、もう無い `-token` フラグを使っていて動かない（未対応）

## 資料の場所
- 文言の前後の一覧: `docs/ui-wording-review.md`
- 課題 0038: `tasks/0038-first-attach-thumbnail.md`（tasks ブランチ側が最新）
