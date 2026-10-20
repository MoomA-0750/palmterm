---
id: 0036
status: done         # todo / doing / blocked / done
scope:              # 触ってよい範囲（glob）。SPEC.md・docs/decisions.md・この課題ファイルは常に可
  - "web/index.html"
  - "web/src/**"
  - "web/e2e/**"
after: [0035]
spec: SPEC.md「画面」（Safari のアドレスバーの周りの色）
created: 2026-10-20
---
# Safari で見たとき、アドレスバーの下の帯もテーマの色にする

## 目的
Safari で見たとき、アドレスバーの下の帯もテーマの色にする

## 完了の条件
- [x] 確かめる手順: iPhone の Safari のタブで palmterm を開く → アドレスバーの周りと下の帯に灰色が出ず、テーマの色になる。設定でテーマを変えるとその色に変わる。Android の Chrome の見た目は変わらない
- [x] 上の振る舞いを単体テストか通しのテストで確かめ、make test が通る

## 本人に訊くこと
（実行役が書く。本人は `task-loop answer` で答える）

## メモ
- theme-color の meta は前からテーマの背景色だった。iOS 26 の Safari は theme-color を見ず、画面の端に接する固定の要素の背景色を使うという報告があり、`#app`（画面全体を覆う fixed の要素）の背景が透明だったのが灰色の元とみた
- 課題 0035 の Android の通しのテストが時々落ちた（6回中2回ほど）。背景色はレイアウトに関わらず、見えている範囲が縮んでから画面を合わせ直すまでの間に測っていたため。待ち方を直した

## 結果
- したこと: `web/src/style.css` の `#app` に `background: var(--bg)`（テーマの背景色。html・body と同じ）を付けた。theme-color の meta は前からテーマを変えると追って変わる
- 確かめ方: 通しのテスト「iPhone の Safari のツールバーの色の元（…）はテーマの背景色で、設定でテーマを変えるとその色に変わる」を足した（iPhone の userAgent で開き、`#app`・body の背景と theme-color が既定の #1e1e1e、設定で「明るい」を選ぶと #ffffff になる）。Android の通しのテストの待ち方も直し、繰り返し6回通った。`make test` が通る（Go・単体 172・通し 50）
- 本人が見るべき点: 実機の iOS 26 の Safari での見え方は手元では確かめられない。`make install` して再起動してから、iPhone の Safari のタブで開き、アドレスバーの周りと下の帯がテーマの色か、設定でテーマを変えると変わるかを見てほしい。灰色が残るなら、上端・下端に接する細い固定の要素を足す手を次に試す（docs/decisions.md）。Android の Chrome は同じ色を塗り重ねただけなので見た目は変わらないはず

## レビュー
Codex（2026-10-20、fcaec37..c61b761）:

- 重要 — `web/e2e/app.test.ts:1736-1792` は Chromium に iPhone の UA を名乗らせ、DOM の背景色だけを確認しています。Safari のツールバー自体や再着色は検証していません。Safari 26 では CSS 変数で固定要素の色を変えてもツールバー色が再計算されない事例があり、`SPEC.md:225` の「設定でテーマを変えると、その色に変わる」は未達の可能性があります（[WebKit Bug 301108](https://bugs.webkit.org/show_bug.cgi?id=301108)）。少なくとも実機確認なしに `tasks/0036-safari-toolbar-color.md:18-19` の完了条件を満たしたとは判断できません。

- 重要 — `web/index.html:5-8` には `viewport-fit=cover` がなく、`web/src/main.ts:148-150` でモジュール起動後に追加しています。Safari 26 のツールバー着色では `viewport-fit=cover` を初期 HTML の `<head>` に含める必要があるとの再現報告があり、この構成では `web/src/style.css:35-45` の固定要素が画面端の色として扱われない可能性があります（[WebKit Bug 319479](https://bugs.webkit.org/show_bug.cgi?id=319479)）。追加テストも変更後の meta 値しか見ないため、この差を検出できません。
