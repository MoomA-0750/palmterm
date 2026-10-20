---
id: 0034
status: done         # todo / doing / blocked / done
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
- [x] README.ja.md と README.md の通知の段が、「設定」→「通知」のスイッチをオンにする（切るときはオフにする）書き方になり、「オンにする」「切る」「Turn on」「Turn off」のボタンを押す書き方が残っていない
- [x] 同じ段のほかの手順（許可・取り消し・logout-all・鍵の置き場）は今の動きと合ったまま

## 本人に訊くこと
（実行役が書く。本人は `task-loop answer` で答える）

## メモ
（実行役が書く。試してだめだったこと）

## 結果
- 何をしたか: README.ja.md の通知の段を「「設定」→「通知」のスイッチをオンにし、通知を許可する」「「通知」のスイッチをオフにする、…で届かなくなる」に直した。README.md も同じく「turn on the **Notifications** switch」「Turning the **Notifications** switch off, …」に直した。動きは変えていないので SPEC.md は直していない
- どう確かめたか: `grep -n "オンにする\|「切る」\|Turn on\|Turn off" README.ja.md README.md` が何も返さないこと。許可・iPhone/iPad の条件・取り消し・logout-all・`vapid.pem` の手順は SPEC.md「画面を閉じている端末への通知（Web Push）」の節と読み合わせて、合っていることを確かめた（書き換えていない）
- 本人が見るべき点: 鍵の行の「各端末で通知をオンにし直す」はボタン名ではなくスイッチの状態として読めるのでそのままにした

## レビュー
Codex（2026-10-20、82f1e30..69b6b3d）:

指摘なし
