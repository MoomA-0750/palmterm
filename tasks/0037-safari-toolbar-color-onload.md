---
id: 0037
status: doing        # todo / doing / blocked / done
scope:              # 触ってよい範囲（glob）。SPEC.md・docs/decisions.md・この課題ファイルは常に可
  - "web/index.html"
  - "web/src/**"
  - "web/e2e/**"
  - "*.go"
after: []           # 先に done になっていてほしい課題の id（例: [0003, 0005]）。それまで run は後回しにする
spec: SPEC.md「〇〇」
created: 2026-10-20
---
# Safari で開いた直後や読み込み直した直後から、アドレスバーの周りをテーマの色にする

## 目的
Safari で開いた直後や読み込み直した直後から、アドレスバーの周りをテーマの色にする

## 完了の条件
- [ ] 確かめる手順: iPhone の Safari のタブで palmterm を開く、または読み込み直す → キーボードを出す前から、アドレスバーの周りと下の帯がテーマの色になる。設定でテーマを変えるとその色に変わる。ホーム画面の palmterm の下の余白とキーボードの動き（0035）は今のまま。Android の Chrome の見た目は変わらない
- [ ] 上の振る舞いを単体テストか通しのテストで確かめ、make test が通る

## 本人に訊くこと
（実行役が書く。本人は `task-loop answer` で答える）

## メモ
（実行役が書く。試してだめだったこと）

## 結果
（実行役が書く。何をしたか／どう確かめたか／本人が見るべき点）

## レビュー
（task-loop が Codex の指摘を書き足す）
