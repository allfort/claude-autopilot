# 初めての準備（プロジェクトの知識を作る）

`node $S/project.mjs exists` が通らないプロジェクトで、`/autopilot` か `/autopilot-plan` が最初に行う。プロジェクトの既存のやり方を読み取り、案を見せ、人が確かめてから、知識のディレクトリ（`node $S/project.mjs dir`）に書く。プロジェクトのリポジトリには何も書かない。

origin がないときは、キー（英数字と - だけ）を人に決めてもらい、`AUTOPILOT_PROJECT_KEY=<キー>` を付けて走らせるよう伝える。

## 1. 読み取る

- **規約**：`CLAUDE.md`、`AGENTS.md`、`README.md`、`CONTRIBUTING.md`、`.claude/rules/`、`docs/` の決まりの文書。PR テンプレート（`.github/pull_request_template.md` など）。
- **確かめのコマンド**：`package.json` の scripts、`Makefile`、`mise.toml`、`justfile`、`Taskfile.yml`、CI のワークフロー（`.github/workflows/`）、pre-commit の設定。整形、静的解析、型、テストが、何で走るか。どれが重いか。
- **PBI と SBI の表し方**（GitHub Issues のとき）：
  - Issue テンプレート（`.github/ISSUE_TEMPLATE/`）
  - 使われているラベル（`gh label list`）とマイルストーン
  - 親子の付け方（サブ Issue、本文のタスクリスト、「Part of #12」などの書き方。`gh issue list --state all --limit 50 --json number,title,labels,body` で最近の形を見る）
  - GitHub Projects のフィールドと Status の値（`gh project list`、`gh project field-list`）
  - 本文の見出しの形
- **よく付くレビューの指摘**：最近マージされた PR（`gh pr list --state merged --limit 30`）に付いたレビューコメント（`gh api repos/<owner>/<repo>/pulls/<PR>/comments` と `gh pr view <PR> --comments`）。何度も付く種類の指摘を拾う。
- **全体設計が要る境目**：アーキテクチャの決まりの文書があれば、どこに触ると設計の判断が要るか（ドメイン層、DB のマイグレーション、公開 API など）。

既存のやり方が読み取れないとき（Issue が少ない、ラベルを使っていないなど）は、一般的な形（PBI は親の Issue、SBI はサブ Issue、状態は Projects の Status かラベル）を推す案として出す。

## 2. 案を見せて確かめる

次の案を、読み取った根拠（どのファイル、どの Issue から読んだか）と一緒に見せる。推した案と、読み取ったものとを分けて書く。人が直したら、直して見せ直す。

| ファイル | 中身 |
|---|---|
| `worker.yml` | 作業員の手順。`worker.example.yml` を元に、プロジェクトのやり方で書き直す：読む文書、テストファーストの手引き、作り方の決まり（`prompt` の段）、整形、静的解析、生成物のずれ、テスト（`run` の段。CI やタスクの定義から読み取り、触れる対象ごとに `paths` を付ける）、敵対的レビュー（`autopilot/review`。DB や設計のように特定のパスにだけ要る観点は、`paths` と `rules` と `focus-file` を付けた別の段にする）、PR（`autopilot/open-pr`）。軽い検査とレビューを先に、重いテストを後に置くと、指摘を直すたびに重いテストを走らせ直さずに済む。形は README の「作業員の手順」 |
| `config.json` | 作業員に禁じるコマンド（`deny`。デプロイ、本番のデータに触るもの、共有の資源を使うもの）と、許す読むだけのコマンド（`allow`。PBI と SBI を読む `gh issue view` など）、既定から変える値。既定と同じ項目は書かない |
| `tracker.md` | PBI と SBI の表し方：作り方（コマンドか MCP の道具）、親子の付け方、本文の見出し、状態（未着手、対応中、レビュー待ち、完了、保留）をどう表し、どう書き換えるか、ID と URL の形 |
| `instructions.md` | worker.yml の段が読ませる、このプロジェクトのやり方：規約の文書の一覧、依存を入れるコマンド、テストの置き場と書き方、全体設計が要る境目（まとめ役も読む）、PR の説明の書き方 |
| `conventions.md` | よく指摘されること。1つずつ、何をするか（しないか）と、理由を1行で。拾えなければ空で始める |

## 3. 書く

確かめた案を知識のディレクトリに書き、`node $S/project.mjs workflow` が通ることを確かめる（通らなければ理由を読んで直す）。このスキルのリポジトリでコミットする（`git -C ~/.claude/skills/autopilot add -A projects/<キー> && git -C ~/.claude/skills/autopilot commit -m "<キー> の知識を足す"`。push は頼まれたときだけ）。

やり方が変わったときは、知識のディレクトリのファイルを直すか、ディレクトリを消して、この準備をやり直す。
