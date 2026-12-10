# claude-autopilot

大きな仕事を PR 1つ分ずつに分け、**レビューで指摘されない PR を、少しずつ出す** Claude Code のスキル。

チームで開発していて、人のレビューのリードタイムが一番のボトルネックになる前提で作っている。だから、出す PR の数や速さではなく、レビューで指摘されないことを最も大事にする。autopilot は PR を出すところまでを受け持ち、レビュー、レビューでの直し、マージは人が行う。

## 入れる

Claude Code、Git、GitHub（`gh` にログイン）、Node.js、jq、perl が要る。既定のレビュー役は [Codex CLI](https://github.com/openai/codex)（`codex login`）。

```bash
git clone git@github.com:allfort/claude-autopilot.git ~/Documents/Git/claude-autopilot
```

```bash
~/Documents/Git/claude-autopilot/install.sh
```

`~/.claude/skills/autopilot`、`~/.claude/skills/autopilot-plan`、`~/.claude/agents/autopilot-worker.md` に、このリポジトリへのシンボリックリンクを張る。直したスキルとスクリプトは、次の実行からそのまま効く。

使うプロジェクトの checkout で `/autopilot <仕事の説明か PBI>` と打つ。初めてのプロジェクトでは、まずプロジェクトの既存のやり方を読み取り、設定の案を見せて確かめてもらう。

## 役割

| 役 | すること | しないこと |
|---|---|---|
| 人 | 全体設計の承認、グラフの確認、相談への答え、レビュー、直し、マージ | |
| まとめ役（`/autopilot` の会話） | 計画、グラフ、作業員を立てる、状態を確かめる、作業員の時間の使い方を是正する、相談を人に渡す | コードを書く、どの点を立てるかを選ぶ |
| 作業員（サブエージェント `autopilot-worker`） | SBI 1つを、テストから PR まで作る | 関所を通さずに push、PR の作成、外への書き込みをする |
| スクリプト | 状態（キュー）、関所の通過の記録、PR を出してよいかの判断、作業員の禁止 | 判断 |

## 流れ

```
/autopilot <仕事の説明 か PBI>
 │
 ├─ 0. 準備：origin からプロジェクトを割り出し、知識を読む（なければ初めての準備）
 ├─ 1. 計画：PBI（ゴールと受け入れ基準）を作り、SBI（PR 1つ分）に縦に切る
 │     設計の境目に触るなら：全体設計 → 敵対的レビュー → ■人の承認
 ├─ 2. グラフ：SBI ごとに点（依存、触るファイル）。■人の確認
 ├─ 3. 回す：依存が main に入った点を、作業中＋レビュー待ちが上限（既定 4）に収まる分だけ立てる
 │     レビュー待ちだけが残ったら、一覧を報告して止まる
 │
 │   …… 人がレビューし、直し、マージする ……
 │
 ├─ /autopilot の打ち直し：キューの続きから
 │     マージ済みの PR に付いた人の指摘から、conventions.md に足す案を作り ■確かめてから書く
 └─ 4. 締め（全部マージされたら）：ゴールを main と突き合わせ、全体の差分を設計の観点で1回レビューする

■ = 人を待って止まる所
```

作業員の流れ:

```
読む → テストファースト → 規約に照らす → 関所（config の gates を順に）
  ├─ 指摘の関所：指摘がなくなるまで「直す → 見せ直す」（上限は max_rounds）
  └─ 合否の関所：落ちたら直して、はじめの関所から通し直す
  ├─ 全部の関所が HEAD で通った → open-pr.sh で PR → 報告
  └─ 収束しない、止まった → PR を出さず、相談として報告
```

点の状態:

```
pending ─依存が main に入る→ running ─PR を出した→ in_review ─マージ→ done
                               │                       │
                               └──────→ consult ←──────┘ PR が閉じられた
                            consult に依存する pending の点は stranded
```

## 構成

```
install.sh                         シンボリックリンクを張る
skills/autopilot/
  SKILL.md                         まとめ役の手順
  setup.md                         初めての準備（プロジェクトの知識を作る）
  defaults.json                    既定の設定
  scripts/
    project.mjs                    プロジェクトの割り出しと、設定の重ね合わせ
    queue.mjs                      キュー（点、依存、上限、状態）
    gate.sh                        関所を1つ回し、HEAD の SHA に通過を記録する
    open-pr.sh                     全部の関所が HEAD で通っていれば push して PR にする
    guard-bash.mjs guard-write.mjs guard-mcp.mjs   作業員の hook
    lib.sh                         スクリプトが共有する関数
    test/                          スクリプトのテスト（test/run.sh）
  reviewers/
    codex.sh claude.sh             指摘の関所のレビュー役
  projects/<owner>-<repo>/         プロジェクトごとの知識
    config.json  instructions.md  tracker.md  conventions.md
skills/autopilot-plan/SKILL.md     計画とグラフだけを行う
agents/autopilot-worker.md          作業員の定義
```

状態は、使うプロジェクトの `<git の共通ディレクトリ>/autopilot/` に置く（コミットに入らない）。作業員の worktree は `<プロジェクト>/.claude/worktrees/autopilot-<PBI>-<SBI>` に切り、`.git/info/exclude` で git から隠す。

## プロジェクトの知識

`git remote get-url origin` の `owner/repo` を `owner-repo` にしたものをキーにし、`skills/autopilot/projects/<キー>/` を読む。clone の場所や worktree によらず、同じ知識を読む。ないときは初めての準備（[setup.md](skills/autopilot/setup.md)）を行う。

| ファイル | 読むもの | 中身 |
|---|---|---|
| `config.json` | スクリプト | 関所、作業員の禁止と許可、上限。`defaults.json` に重ねる |
| `instructions.md` | まとめ役と作業員 | このプロジェクトでの足し引き（読む文書、作り方、全体設計が要る境目、飛ばす段）。共通の手順より優先 |
| `tracker.md` | まとめ役と作業員 | PBI と SBI の表し方（置き場、親子、状態、本文の見出し） |
| `conventions.md` | 作業員と指摘の関所 | よく指摘されること。打ち直しのたびに育てる |

書き足したら、このリポジトリでコミットする（push は頼まれたときだけ）。

## カスタマイズ

**任せてよいことは自然言語（Markdown）、必ず守らせたいことはスクリプト（`config.json`）** に書く。

```jsonc
// skills/autopilot/projects/<キー>/config.json（defaults.json に重なる。gates は丸ごと置き換わる）
{
  "base": "main",                       // 省くと origin の既定のブランチ
  "limit": 4,                           // 作業中とレビュー待ちを合わせた上限
  "gates": [
    { "name": "lint",   "kind": "pass",     "run": "npm run lint" },
    { "name": "test",   "kind": "pass",     "run": "npm test", "timeout": 1200 },
    { "name": "review", "kind": "findings", "run": "@codex", "max_rounds": 3 },
    { "name": "db",     "kind": "findings", "run": "@codex",
      "paths": ["db/migrations/**"], "rules": ["docs/db-rules.md"], "prompt": "db-review.md" }
  ],
  "deny":  [{ "pattern": "npm run deploy", "reason": "デプロイは人が行う" }],
  "allow": ["gh issue view", "gh pr view"]
}
```

### 関所の約束

関所は並べた順に回し、PR は、並んだ関所が全部いまの HEAD で通ったときだけ出す。

| 種類 | 走らせ方 | 結果 |
|---|---|---|
| 合否（`pass`） | worktree で `run` を `bash -c` で走らせる | 終了コード 0 で通過、ほかは要修正（出力の末尾を見せる） |
| 指摘（`findings`） | `run` に、頼み方のファイルと、HEAD を切り出した読むだけの checkout を渡す。`@codex` と `@claude` は `reviewers/` の同梱のレビュー役 | 標準出力に `{"findings":[{"level":"must|should|want|nit","issue":"…"}]}`。must か should が1つでもあれば要修正 |

- `paths`：差分がこの glob に触れたときだけ走らせる（触れなければ通過として記録する）。
- `rules`：指摘の関所の頼み方に、そのファイル（リポジトリの中の相対パス）の中身を足す。
- `prompt`：指摘の関所の頼み方に足す観点。プロジェクトの知識のディレクトリの中の相対パス。
- `max_rounds`：要修正が何回続いたら相談に回すか（既定は `defaults.json`）。
- `timeout`：関所1回の持ち時間（秒）。

指摘の関所には、受け入れ条件、作業員の判断の記録、`conventions.md`、`instructions.md` が必ず渡る。

### 作業員の禁止と許可

hook が、作業員の Bash を1区切りずつ見る。素の `git push`、`gh`、コミットの前の hook を飛ばすこと、ブランチと worktree の作り替え、キューを書くことは、いつも断る。`deny` で断るものを足し、`allow` で前置きが合うコマンドを、`gh` などの禁止から外す。関所のスクリプトはフォアグラウンドで走らせる（バックグラウンドは断る）。

## エンジンの決まり（変えられない）

1. 状態は、報告ではなく事実（キュー、PR、main）で決める。
2. PR は、並んだ関所が全部いまの HEAD で通ったときだけ出す。
3. 作業員は、関所を通してしか外へ出せない。
4. まとめ役はコードを書かず、どの点を立てるかも選ばない。
5. 指摘を残した PR は出さない。別の PR に回すこともしない。

## 確かめる

```bash
skills/autopilot/scripts/test/run.sh
```
