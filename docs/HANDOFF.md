# 引き継ぎ（今の状態）

更新: 2026-12-05

## 目的
共通の決まり（~/.codex/AGENTS.md「アプリの日本語・英語の両対応」）に合わせ、言語を「自動・日本語・English」にし、既定はブラウザ（navigator.languages）・PC の言語に従わせる（本人の依頼）。

## どこまでできたか
- サーバー（commit 2c3d9b8）: 設定ファイルの `language` に `auto` を足し、書かないときの既定を `en` から `auto` にした。言語の決め方は `lang.go` に集めた（`langOf(r)` はブラウザへの応答＝Accept-Language、`tr()` は PC の側の文＝LC_ALL/LC_MESSAGES/LANG、下の関数のエラーは両方の文を持つ `errorf` → `langOf(r).text(err)`）。通知の既定の本文は、通知を有効にしたときのブラウザの言語を宛先と一緒に覚えて送る
- Web（commit 3c4c17d）: 設定画面の「言語」の行を「自動」「日本語」「English」にした。`resolveLang`（web/src/i18n.ts）で決める。辞書の既定を英語にし、二つの言語のキーがそろっているかを試験で確かめる
- SPEC.md・README.md・README.ja.md・config.example.toml・docs/decisions.md（「2026-12-05 言語に「自動」を足し…」）も合わせた
- 試験: go test（手元）通過、単体 176 件（手元・VM）通過。通しのテストは VM で 51 件中 49 件通過。落ちた2件（`[font] の family・file …`・`[font] の stack（版 2）…`。"Palmterm Files" のはずが "Palmterm Probe"）は、変更前の commit c7652c0 でも VM で同じく落ち、手元では2件とも通るので、今回の変更ではなく VM の環境による（前の引き継ぎの時点では VM で通っていた。VM の型か apt の chromium・フォントの版が変わったとみる。未調査）
- push はしていない（温める指示）

## 残り・次にやること
- VM でだけ落ちるフォントの通しのテスト2件の原因調べ（今回の変更とは別。急がない）
- push（本人の了承のあと）
- 前からの残り: 課題 0038 の main への取り込み（`task-loop merge`）と実機での確認

## 本人の判断待ち
- なし（設定の置き場所を「端末ごと」ではなく設定ファイルにしたのは仮決定。理由と戻し方は decisions.md）

## 注意
- 既定が `auto` になったので、`language` を書いていない設定ファイルでは、日本語の iPhone・iPad は日本語の画面になる（前は英語）
- 前から通知を有効にしていた端末は言語を覚えていないので、文の無い通知は PC の言語になる。通知を切って入れ直すと覚える
- 通しのテストはブラウザを `locale: "en-US"` で開く（ブラウザの言語で画面が変わるようになったため）
- claude-lab の build の型には Go・Node・tmux・chromium が無い。VM で回すときは、Go 1.26 と Node 24 を公式から落とし、apt で tmux・ffmpeg・chromium を入れる（VM では TestHistoryAndPaneState がプロンプトの違いで落ちるので、Go の試験は手元で）
- VM で通しのテストを回す手順: Go・Node・apt を入れて `make palmterm` → `npm test` → `npm run test:e2e > e2e-result.txt` を `claude-lab job build . --pull e2e-result.txt -- …` で（e2e-result.txt は .gitignore 済み。worktree は送れないので、古い commit を試すときは clone する）
- 通しのテストは終わるまで何も出力しないので、bgguard で包むときは `--stall` を長め（1400 秒など）にする
- `npx vitest run`（src を付けない）は通しのテストまで走る。単体だけなら `npm test`
- README 用の撮影スクリプト `web/scripts/screenshot.mjs` は、もう無い `-token` フラグを使っていて動かない（未対応）

## 資料の場所
- 言語の決め方: `lang.go`、`web/src/i18n.ts` の `resolveLang`
- 判断の理由: `docs/decisions.md`
- 課題 0038: `tasks/0038-first-attach-thumbnail.md`（tasks ブランチ側が最新）
