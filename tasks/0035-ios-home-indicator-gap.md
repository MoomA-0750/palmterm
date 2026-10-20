---
id: 0035
status: done         # todo / doing / blocked / done
scope:              # 触ってよい範囲（glob）。SPEC.md・docs/decisions.md・この課題ファイルは常に可
  - "web/index.html"
  - "web/src/**"
  - "web/e2e/**"
after: []           # 先に done になっていてほしい課題の id（例: [0003, 0005]）。それまで run は後回しにする
spec: SPEC.md「〇〇」
created: 2026-10-20
---
# iPhone のホーム画面の palmterm で、下の段がホームバーに重ならないようにする

## 目的
iPhone のホーム画面の palmterm で、下の段がホームバーに重ならないようにする

## 完了の条件
- [x] 確かめる手順: iPhone のホーム画面から palmterm を開く → テキストボックスと下のボタンの下にホームバーの分の余白があり、ホームバーに重ならない。Android の Chrome でキーボードを出しても下の段が潜らない（da87f94 で直したことが戻らない）
- [x] 上の振る舞いを単体テストか通しのテストで確かめ、make test が通る

## 本人に訊くこと
（実行役が書く。本人は `task-loop answer` で答える）

## メモ
- PC の Chromium（headless）は viewport-fit に関係なく safe-area の値を返すので、通しのテストでは「端まで描くか」を viewport の meta の中身で確かめた。iOS の実機での描き方は通しのテストでは確かめられない

## 結果
- 何をしたか
  - iPhone・iPad と分かったときだけ、読み込み時に viewport の meta へ viewport-fit=cover を足す（web/src/safearea.ts、main.ts）。これで iOS の safe-area-inset-bottom が効き、下の段（#inputbar）に 4px＋ホームバーの分の余白が付く。Android は今までどおり cover にしない（da87f94 の直しは保つ）
  - ソフトキーボードが出ている間は `<html class="keyboard">` にして余白を外す（キーボードの上に隙間が空かないように）
  - 全画面の板（設定・コピーモード・端末・フォント・テーマ）の下にも同じ余白を付けた。大きい画面の浮いた板には付けない
- どう確かめたか
  - 単体テスト web/src/safearea.test.ts（iPhone・Mac を名乗る iPad を見分ける、meta に足す）
  - 通しのテスト「ホームバーの余白」（web/e2e/app.test.ts）: ホームバー 34px を CDP で作り、iPhone の userAgent では meta に viewport-fit=cover が入り下の段の下の余白が 38px、見えている範囲を縮める（キーボード）と 4px に戻って下の段が見えている範囲の下端に付く。Android の userAgent では meta に viewport-fit が無く、縮めても下の段が見えている範囲に収まる
  - make test が通った（Go、単体 172 件、通し 49 件）
- 本人が見るべき点（実機。`make install` して palmterm を入れ替えてから）
  - iPhone のホーム画面から開き、テキストボックスと下のボタンがホームバーより上にあるか。キーボードを出したとき、キーボードと下の段の間に隙間が空かないか
  - iPad（Safari・ホーム画面）でも同じか。iPadOS は Mac を名乗るのでタッチの点数で見分けている
  - Android の Chrome でキーボードを出しても下の段が潜らないか（変えていないはずだが念のため）
  - Safari のタブで開いたときも cover になる。横向きで左右の切り欠きの余白が今までどおりか

## レビュー
（task-loop が Codex の指摘を書き足す）
