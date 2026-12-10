# claude-autopilot

大きな仕事を PR 1つ分ずつの SBI に分け、依存のグラフにして、**作業員を並べて進める** Claude Code のスキル。どの PR も、テストファーストと規約の照らし合わせと敵対的レビューを通し、**チームのレビューで指摘されない質にしてから出す**。

チームで開発していて、人のレビューのリードタイムが一番のボトルネックになる前提で作っている。だから、PR の質の基準は、レビューで指摘されないことに置く。autopilot は PR を出すところまでを受け持ち、レビュー、レビューでの直し、マージは人が行う。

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
| 作業員（サブエージェント `autopilot-worker`） | SBI 1つを、テストから PR まで作る | open-pr.sh を通さずに push、PR の作成、外への書き込みをする |
| スクリプト | 状態（キュー）、検査の段の通過の記録、PR を出してよいかの判断、作業員の禁止 | 判断 |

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
worker.yml の段を上から順に（例：読む → テストファースト → 作る → 規約に照らす → lint → レビュー → テスト → PR）
  ├─ 指示の段（prompt）：作業員が従う
  ├─ 検査の段（run、autopilot/review）：step.sh で走らせる。要修正なら直して on-fix の段から（上限は max-rounds）
  ├─ PR の段（autopilot/open-pr）：前の検査の段が全部 HEAD で通っていれば PR → 報告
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
  worker.example.yml               作業員の手順の雛形（初めての準備で書き直す）
  scripts/
    project.mjs                    プロジェクトの割り出し、設定の重ね合わせ、worker.yml の確かめ
    queue.mjs                      キュー（点、依存、上限、状態）
    step.sh                        検査の段を1つ走らせ、HEAD の SHA に通過を記録する
    open-pr.sh                     前の検査の段が全部 HEAD で通っていれば push して PR にする
    vendor/js-yaml.mjs             worker.yml を読む（MIT）
    guard-bash.mjs guard-write.mjs guard-mcp.mjs   作業員の hook
    lib.sh                         スクリプトが共有する関数
    test/                          スクリプトのテスト（test/run.sh）
  reviewers/
    codex.sh claude.sh             レビューの段の同梱のレビュー役
  projects/<owner>-<repo>/         プロジェクトごとの知識（手元にだけ置く。Git に入れない）
    worker.yml  config.json  instructions.md  tracker.md  conventions.md
skills/autopilot-plan/SKILL.md     計画とグラフだけを行う
agents/autopilot-worker.md          作業員の定義
```

状態は、使うプロジェクトの `<git の共通ディレクトリ>/autopilot/` に置く（コミットに入らない）。作業員の worktree は `<プロジェクト>/.claude/worktrees/autopilot-<PBI>-<SBI>` に切り、`.git/info/exclude` で git から隠す。

## プロジェクトの知識

`git remote get-url origin` の `owner/repo` を `owner-repo` にしたものをキーにし、`skills/autopilot/projects/<キー>/` を読む。clone の場所や worktree によらず、同じ知識を読む。ないときは初めての準備（[setup.md](skills/autopilot/setup.md)）を行う。

| ファイル | 読むもの | 中身 |
|---|---|---|
| `worker.yml` | 作業員とスクリプト | 作業員の手順。段を上から順に行う |
| `config.json` | スクリプト | 作業員の禁止と許可、上限、既定の値。`defaults.json` に重ねる |
| `instructions.md` | まとめ役と作業員 | このプロジェクトでの足し引き（読む文書、作り方、全体設計が要る境目、飛ばす段）。共通の手順より優先 |
| `tracker.md` | まとめ役と作業員 | PBI と SBI の表し方（置き場、親子、状態、本文の見出し） |
| `conventions.md` | 作業員とレビューの段 | よく指摘されること。打ち直しのたびに育てる |
| そのほか | 段が名指したもの | レビューの段の観点（`focus-file`）など |

知識はプロジェクトに依存するので、手元にだけ置き、このリポジトリには入れない（`.gitignore` で外している）。このリポジトリに入れるのは、どのプロジェクトにも依存しない仕組みだけにする。

## カスタマイズ

**任せてよいことは自然言語、必ず守らせたいことはスクリプト** に書く。作業員の手順は `worker.yml` に、GitHub Actions の `steps` のように書く。既定の段はなく、段は全部プロジェクトが書く（雛形は `worker.example.yml`）。

### 作業員の手順（worker.yml）

```yaml
# skills/autopilot/projects/<キー>/worker.yml
name: 作業員
steps:
  - id: read
    name: 読む
    prompt: instructions.md と conventions.md を読み、挙げられた規約の文書を読む。
  - id: proto
    prompt: 試作を先に直す。
    if: 画面を変える SBI                 # 当たるかは作業員が判断する
  - id: build
    prompt: テストを先に書き、通るように作ってコミットする。
  - id: lint
    run: npm run lint
    paths: [src/**]                      # 差分が触れたときだけ走らせる
  - id: review
    uses: autopilot/review
    with:
      reviewer: codex                    # codex か claude。ほかは run: にコマンド
      rules: [docs/rules.md]             # 頼み方に足す、リポジトリの文書
      focus: 名前の付け方を見る           # 頼み方に足す観点（focus-file で知識のファイルも渡せる）
    on-fix: build                        # 要修正なら、直してこの段から
    max-rounds: 3
  - id: test
    run: npm test
    timeout-minutes: 20
  - id: pr
    uses: autopilot/open-pr              # ちょうど1つ、いちばん最後に置く
```

| 段 | 意味 | 守らせ方 |
|---|---|---|
| `prompt` | 作業員への指示。`if` で当たる SBI を絞れる | 作業員が従う（任せる） |
| `run` | コマンド。終了コード 0 で通過 | `step.sh` が走らせ、SHA ごとに記録する（守らせる） |
| `uses: autopilot/review` | 敵対的レビュー。レビュー役は標準出力に `{"findings":[{"level":"must|should|want|nit","issue":"…"}]}` を返し、must か should があれば要修正 | 同上 |
| `uses: autopilot/open-pr` | PR を出す | 前の検査の段が全部、いまの HEAD で、いまの定義のまま通っていなければ止める |

検査の段（`run` と `autopilot/review`）に書けるもの:

- `paths`：差分がこの glob に触れたときだけ走らせる（触れなければ通過として記録する）。
- `on-fix`：要修正のとき、直してどの段から行い直すか（この段か、前の段）。省くと最初の検査の段。
- `max-rounds`：要修正が何回続いたら相談に回すか（既定は設定の `max_rounds`）。
- `timeout-minutes`：段1回の持ち時間（既定は設定の `timeout` 秒）。

レビューの段には、受け入れ条件、作業員の判断の記録、`instructions.md`、`conventions.md` が必ず渡る。段の中身（`run`、`paths`、`with` など）を変えると、前の通過の記録は使わない。

### 設定（config.json）

```jsonc
// skills/autopilot/projects/<キー>/config.json（defaults.json に、項目ごとに重なる）
{
  "base": "main",                       // 省くと origin の既定のブランチ
  "limit": 4,                           // 作業中とレビュー待ちを合わせた上限
  "max_rounds": 3,                      // 検査の段の max-rounds の既定
  "timeout": 1800,                      // 検査の段の持ち時間の既定（秒）
  "deny":  [{ "pattern": "npm run deploy", "reason": "デプロイは人が行う" }],
  "allow": ["gh issue view", "gh pr view"]
}
```

### 作業員の禁止と許可

hook が、作業員の Bash を1区切りずつ見る。素の `git push`、`gh`、コミットの前の hook を飛ばすこと、ブランチと worktree の作り替え、キューを書くことは、いつも断る。`deny` で断るものを足し、`allow` で前置きが合うコマンドを、`gh` などの禁止から外す。`step.sh` と `open-pr.sh` はフォアグラウンドで走らせる（バックグラウンドは断る）。

## エンジンの決まり（変えられない）

1. 状態は、報告ではなく事実（キュー、PR、main）で決める。
2. PR は、worker.yml の検査の段が全部いまの HEAD で通ったときだけ出す。
3. 作業員は、`open-pr.sh` を通してしか外へ出せない。
4. まとめ役はコードを書かず、どの点を立てるかも選ばない。
5. 指摘を残した PR は出さない。別の PR に回すこともしない。

## 確かめる

```bash
skills/autopilot/scripts/test/run.sh
```
