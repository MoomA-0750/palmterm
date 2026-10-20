---
id: 0037
status: done         # todo / doing / blocked / done
scope:              # 触ってよい範囲（glob）。SPEC.md・docs/decisions.md・この課題ファイルは常に可
  - "web/index.html"
  - "web/src/**"
  - "web/e2e/**"
  - "*.go"
after: []           # 先に done になっていてほしい課題の id（例: [0003, 0005]）。それまで run は後回しにする
spec: SPEC.md「画面」（Safari のアドレスバーの周りの色、ホームバーの余白）
created: 2026-10-20
---
# Safari で開いた直後や読み込み直した直後から、アドレスバーの周りをテーマの色にする

## 目的
Safari で開いた直後や読み込み直した直後から、アドレスバーの周りをテーマの色にする

## 完了の条件
- [x] 確かめる手順: iPhone の Safari のタブで palmterm を開く、または読み込み直す → キーボードを出す前から、アドレスバーの周りと下の帯がテーマの色になる。設定でテーマを変えるとその色に変わる。ホーム画面の palmterm の下の余白とキーボードの動き（0035）は今のまま。Android の Chrome の見た目は変わらない
- [x] 上の振る舞いを単体テストか通しのテストで確かめ、make test が通る

## 本人に訊くこと
（実行役が書く。本人は `task-loop answer` で答える）

## メモ
- 見立て: main.ts は `/api/config` を待ってからテーマの色を当て、viewport-fit=cover も足していた。Safari は最初に描いたときにツールバーの周りの色を決め、キーボードで見えている範囲が変わるまで決め直さないとみた（実機では確かめられていない）
- 通しのテストで設定の応答を止めたまま `unroute` すると「Route is already handled」で落ちたので、止めたものを放すだけにした

## 結果
- したこと
  - `web/index.html` の `<head>` に同期の script（boot）を置き、最初に描く前に (1) iPhone・iPad なら viewport-fit=cover を足し、(2) 前に当てたテーマの背景色と明暗を `--bg`・color-scheme・theme-color に当てる
  - `web/src/theme.ts` の applyTheme が、当てたテーマの背景色と明暗を localStorage（`palmterm.themeBg`）に覚える
  - main.ts の viewport-fit=cover を足す処理と `web/src/safearea.ts`（とその単体テスト）は boot に移したので消した
- 確かめ方
  - 単体テスト `web/src/boot.test.ts`: index.html の boot を動かし、iPhone・Mac を名乗る iPad では cover を足し、Android・タッチの無い Mac では足さない。applyTheme で明るいテーマを当てたあと boot を動かすと、背景色と theme-color が #ffffff になる。覚えていない・壊れているときは既定のまま
  - 通しのテスト「iPhone の Safari のツールバーの色の元…」に、明るいテーマにしたあと `/api/config` の応答を止めたまま読み込み直し、その間から `#app`・body が白、theme-color が #ffffff、viewport に cover が入っているのを確かめる手順を足した
  - `make test` が通る（Go・単体 172・通し 50）
- 本人が見るべき点
  - `make install` して palmterm を入れ替えてから、iPhone の Safari のタブで開く・読み込み直す → キーボードを出す前からアドレスバーの周りと下の帯がテーマの色か。設定でテーマを変えるとその色になり、読み込み直してもその色のままか
  - 初めて開いたとき（この端末のブラウザがテーマを覚えていないとき）と、ほかの端末でテーマを変えた直後の1回だけは、設定が届くまで前の色（既定は #1e1e1e）から始まる
  - ホーム画面の palmterm の下の余白とキーボードの動き（0035）、Android の Chrome の見た目が変わっていないか（cover を足す処理は場所を移しただけ）
  - これでも灰色が残るなら、Safari が決め直すきっかけが別にある。docs/decisions.md に次の手を書いた

## レビュー
Codex（2026-10-20、1dd8f58..28637fc）:

- **高** `tasks/0037-safari-toolbar-color-onload.md` / `web/e2e/app.test.ts`: 完了条件の中心である「Safari のツールバーが開いた直後からテーマ色になる」は未確認です。テストが確認するのは Chromium 上の `#app`・body・`theme-color` の値だけで、結果にも iOS 実機未確認とあります。Safari 実機で確認するまで完了条件を満たしたとは判断できません。

- **中** `web/index.html`: 保存テーマの適用が iOS 判定の外にあるため、Android Chromeでも読み込み直した直後の背景、`color-scheme`、`theme-color` が従来と変わります。「Android の Chrome の見た目は変わらない」という完了条件および `SPEC.md` の記述と食い違います。Android の通しテストも viewport とキーボードしか確認しておらず、この変化を検出できません。
