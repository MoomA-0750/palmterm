---
id: 0034
status: doing        # todo / doing / blocked / done
scope:              # 触ってよい範囲（glob）。SPEC.md・docs/decisions.md・この課題ファイルは常に可
  - "README.ja.md"
  - "README.md"
after: []           # 先に done になっていてほしい課題の id（例: [0003, 0005]）。それまで run は後回しにする
spec: SPEC.md「〇〇」
created: 2026-10-20
---
# README の通知の手順を、設定画面のトグルスイッチに合わせて直す

## 目的
README の通知の手順を、設定画面のトグルスイッチに合わせて直す

## 完了の条件
- [ ] README.ja.md と README.md の通知の段が、「設定」→「通知」のスイッチをオンにする（切るときはオフにする）書き方になり、「オンにする」「切る」「Turn on」「Turn off」のボタンを押す書き方が残っていない
- [ ] 同じ段のほかの手順（許可・取り消し・logout-all・鍵の置き場）は今の動きと合ったまま

## 本人に訊くこと
（実行役が書く。本人は `task-loop answer` で答える）

## メモ
（実行役が書く。試してだめだったこと）

## 結果
（実行役が書く。何をしたか／どう確かめたか／本人が見るべき点）

## レビュー
（task-loop が Codex の指摘を書き足す）
