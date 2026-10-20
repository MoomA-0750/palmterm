---
id: 0036
status: doing        # todo / doing / blocked / done
scope:              # 触ってよい範囲（glob）。SPEC.md・docs/decisions.md・この課題ファイルは常に可
  - "web/index.html"
  - "web/src/**"
  - "web/e2e/**"
after: [0035]
spec: SPEC.md「〇〇」
created: 2026-10-20
---
# Safari で見たとき、アドレスバーの下の帯もテーマの色にする

## 目的
Safari で見たとき、アドレスバーの下の帯もテーマの色にする

## 完了の条件
- [ ] 確かめる手順: iPhone の Safari のタブで palmterm を開く → アドレスバーの周りと下の帯に灰色が出ず、テーマの色になる。設定でテーマを変えるとその色に変わる。Android の Chrome の見た目は変わらない
- [ ] 上の振る舞いを単体テストか通しのテストで確かめ、make test が通る

## 本人に訊くこと
（実行役が書く。本人は `task-loop answer` で答える）

## メモ
（実行役が書く。試してだめだったこと）

## 結果
（実行役が書く。何をしたか／どう確かめたか／本人が見るべき点）

## レビュー
（task-loop が Codex の指摘を書き足す）
