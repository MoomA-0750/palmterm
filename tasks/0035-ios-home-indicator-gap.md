---
id: 0035
status: doing        # todo / doing / blocked / done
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
- [ ] 確かめる手順: iPhone のホーム画面から palmterm を開く → テキストボックスと下のボタンの下にホームバーの分の余白があり、ホームバーに重ならない。Android の Chrome でキーボードを出しても下の段が潜らない（da87f94 で直したことが戻らない）
- [ ] 上の振る舞いを単体テストか通しのテストで確かめ、make test が通る

## 本人に訊くこと
（実行役が書く。本人は `task-loop answer` で答える）

## メモ
（実行役が書く。試してだめだったこと）

## 結果
（実行役が書く。何をしたか／どう確かめたか／本人が見るべき点）

## レビュー
（task-loop が Codex の指摘を書き足す）
