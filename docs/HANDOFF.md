# 引き継ぎ（今の状態）

更新: 2026-12-07

## 目的
取りまとめ役の依頼: VM でだけ落ちるフォントの通しのテスト2件の原因調べと、課題 0038 の main への取り込み。そのあと本人の了承を受けて push と入れ替え。

## どこまでできたか
- 課題 0038 を main へ取り込んだ
- VM だけで落ちたフォント試験2件の原因（フォントの URL の版にパスが無かった）を直した（docs/decisions.md「2026-12-07」）。VM では未確認で、手元で更新時刻をそろえて再現・解消を確かめた
- push 前のレビューの指摘を直した（PC の Ctrl+V の貼り付け、CLI の出力の言語など）。`make test`（Go・単体 176 件・通し 53 件）が通った
- main を e2b982f まで push し、この PC の palmterm を e2b982f に入れ替えて再起動した（2026-12-07）。tmux のセッションは残った
- 実物の確認: 版、サービスが動いていること、ログイン画面が日本語・英語で出ること、ログインなしは 401。ログイン後の画面は実物では未確認（同じソースの通しのテストでは確認済み）
- 戻し方: `~/.local/share/palmterm-rollback/f69775e/` の実行ファイルを `install -m755 … ~/.local/bin/palmterm` して `systemctl --user restart palmterm`。前の版は `language = "auto"` を読めないので、設定ファイルにその行があれば消す（入れ替えた時点では無い）

## 残り・次にやること
- iPhone・Android の実機で課題 0038 を確かめる（開いた直後に画像のボタンで足すとサムネイル。端末をタップしてから足すとすぐ貼る）
- VM の枠が空いていたら、VM でも通しのテストを回す（急がない）

## 本人の判断待ち
- 実機の確認（確認一覧に記録）

## 注意
- 実機で確かめる前に `make install` と `systemctl --user restart palmterm` が要る（make だけでは変わらない）
- 既定の言語が `auto` なので、`language` を書いていない設定ファイルでは、日本語の iPhone・iPad は日本語の画面になる（前は英語）
- 前から通知を有効にしていた端末は言語を覚えていないので、文の無い通知は PC の言語になる。通知を切って入れ直すと覚える
- 通しのテストはブラウザを `locale: "en-US"` で開く
- claude-lab の build の型には Go・Node・tmux・chromium が無い。VM で回すときは、Go 1.26 と Node 24 を公式から落とし、apt で tmux・ffmpeg・chromium を入れる（VM では TestHistoryAndPaneState がプロンプトの違いで落ちるので、Go の試験は手元で）
- VM で通しのテストを回す手順: Go・Node・apt を入れて `make palmterm` → `npm run test:e2e > e2e-result.txt` を `claude-lab job build . --pull e2e-result.txt -- …` で（e2e-result.txt は .gitignore 済み。worktree は送れないので、古い commit を試すときは clone する）
- 通しのテストは終わるまで何も出力しないので、bgguard で包むときは `--stall` を長め（500 秒以上）にする
- `npx vitest run`（src を付けない）は通しのテストまで走る。単体だけなら `npm test`
- README 用の撮影スクリプト `web/scripts/screenshot.mjs` は、もう無い `-token` フラグを使っていて動かない（未対応）

## 資料の場所
- フォントの配信: `fonts.go` の `fontFaces`・`fontVersion`
- 判断の理由: `docs/decisions.md`
