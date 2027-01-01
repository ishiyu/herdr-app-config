# herdr-app-config

[Herdr](https://herdr.dev) の Mac アプリ（`~/.config/herdr-app`）の個人設定と自作の mod。project の thread の一覧の mod（`local-projects`）は [local-projects](https://github.com/ishiyu/local-projects) が持ち、`install.sh` がそちらの置くスクリプトを呼んで置く。

## 入れ方

```sh
ghq get ishiyu/herdr-app-config ishiyu/local-projects
pnpm -C ~/ghq/github.com/ishiyu/herdr-app-config/mods/right-sidebar-local install
~/ghq/github.com/ishiyu/herdr-app-config/install.sh
```

- `themes/*.json`（自作テーマ）は `~/.config/herdr-app/themes/` へファイルごとに symlink する。`settings.json` の `theme` で選ぶ
  - Settings のテーマ選択は `layouts/.state/<layout>.json` に保存され、`settings.json` の `theme` より優先される。`settings.json` の指定が効くのはテーマを一度も選んでいない環境だけ
  - テーマファイルは起動時とテーマを選んだときにしか読まれない。編集したら Settings で選び直すか再起動する
- `layouts/*.json`（同梱の `main` を `layout.clone` で複製した自作 layout）は `~/.config/herdr-app/layouts/` へファイルごとに symlink する
  - `my-layout`: サイドバーの Spaces 欄と Agents 欄を `mods/` の `my-agents` の 1 欄にまとめたもの
    - 右端に `right-sidebar-github` / `right-sidebar-local` を重ねた欄（id は `right-sidebar`、`⌘⇧G` で開閉）を置き、上のタブバーの `+` の右に、その欄のパネルを切り替える `right-sidebar` のボタンを並べる
    - タブ行の右端に、`permission-notify`（agent の許可待ちを macOS の通知にする。画面には何も描かない）を幅 1px の block（id は `permission-notify`）で置く。mod は一度表示されないと動き出さないので、sidebar の開閉で隠れないタブ行に置いている。動かないときは、この block の `size.px` を広げて確かめる
  - symlink の先を編集してもその場では読み込まれない。`layout.switch` で一度ほかの layout へ切り替えて戻すと反映される
- `settings.json` / `keys.json` は `~/.config/herdr-app` へ symlink する。アプリが設定画面から書き戻すと、この repo のファイルが変わる（キー順や `1` → `1.0` の書式も並べ替わる）
- mod は `mods/` の各フォルダ（`main.js` のあるもの）を `~/.config/herdr-app/mods/` へ rsync でコピーする。Herdr のフォルダ監視は symlink の先を追わず、symlink にするとホットリロードが効かないため
  - `right-sidebar-local` は、コピーの前に `pnpm -C mods/right-sidebar-local install` を流して `pele.js` を写しておく（git に入れていない）
  - 一覧の mod `local-projects` は、local-projects の `herdr-mod/install.sh` を呼んで置く（中核の判定のファイルを同梱するので、どのファイルを写すかは local-projects の側で決める）。local-projects の checkout の場所は既定で `<この repo の隣>/local-projects`、`LOCAL_PROJECTS_REPO` で変えられる
  - pane として開くなら `herdr-app do pane.split '{"direction":"right","mod":"<name>"}'`。入れた mod は `herdr-app check ~/.config/herdr-app/mods/<name>` で確かめられる
- 置き換える前の実体は `~/.local/state/herdr-app-config/backup-<時刻>/` に退避する

## mod を編集するとき

```sh
./install.sh --watch   # 要 fswatch（brew install fswatch）
```

`mods/` と、local-projects の `herdr-mod/src`・`core/src` を監視し、保存のたびにコピーし直す。アプリ側（`~/.config/herdr-app/mods/`）を直接編集すると、次の同期で上書きされる。

## mod

`mods/` の 1 フォルダが 1 mod。herdr-app-mods（いまの local-projects）にあった頃の履歴も、`git log --full-history -- mods/<name>` で追える（`right-sidebar-github` などの前の名前 `mods/gh-status` も同じ）。

| mod | 内容 |
|---|---|
| [right-sidebar](mods/right-sidebar/) | 上のタブバーの `+` の右に置く、右サイドバーのパネルを切り替えるボタン（Issues/PRs / .local）。押すとそのパネルを表に出して右サイドバーを開き、表に出ているパネルのボタンをもう一度押すと閉じる。右サイドバー宛ての命令（`herdr-app do right-sidebar.<命令>`）もこの mod が受け、行き先のパネルを表に出してから渡す（mod 宛ての命令は表に出ている mod にしか届かないため）。右サイドバーが閉じていれば開く。命令は `open-<番号>`（PR か issue かは自動で見分ける）/ `chart-<名前>` / `chart-latest`（一番新しいグラフ。そのため `latest.json` は名前では開けない）/ `diagram-<名前>` / `diagram-latest`（一番新しい図。`latest.mmd` は名前では開けない）/ `expand`（.local パネルの Diagrams タブで開いている図の詳細を、expand ⤢ と同じ dialog で開く。図の詳細を開いていない・読み込み中・読めていないときは開かず、理由を通知に出す）/ `back`（表に出ているパネルの詳細から一覧へ戻る）/ `tab-issue` / `tab-pr` / `tab-local` / `tab-chart` / `tab-diagram`。この repo の `my-layout` から使う。layout には id が `right-sidebar` の stack と、その子として id が `right-sidebar-github` / `right-sidebar-local` の block（同名の mod を載せる）が要る |
| [right-sidebar-github](mods/right-sidebar-github/) | フォーカス中の terminal がいる repo の open issue と open PR（CI の集計・draft・レビュー状態）を Issues / PRs のタブで並べるパネル（初期表示は Issues）。一覧の上の検索バーに入れた語で repo 全体（closed / merged も含む）を `gh` で検索し、結果に一覧を置き換える。検索語は GitHub の検索クエリ（`is:closed` `label:` `author:` など）で書ける。初期表示は検索バーに Issues なら `is:open assignee:@me -has:parent-issue`、PRs なら `is:open author:@me` を入れた状態で、空にすると open なもの全件を出す。mine ボタンを押すと検索バーをこの条件に置き換えて検索し直す。行をクリックすると詳細（issue: ラベル・担当者・サブイシューの一覧（完了数 / 総数つき。行をクリックするとそのサブイシューを開き、back で親 issue へ戻る）・Markdown で描いた本文、PR: レビュー・checks・本文）を開く。検索欄に `#1234` のように番号だけを入れて Enter を押すと、その詳細を開く（PR か issue かは自動で見分ける）。`tab-issue` 命令は検索欄を全選択してフォーカスし、Enter で元の terminal へ戻す。一覧は自動では取り直さず、↻ ボタンを押したときだけ取り直す（初めて表示する repo だけは開いた時点で取得する）。`gh` CLI を実行する |
| [right-sidebar-ci](mods/right-sidebar-ci/) | フォーカス中の terminal がいる repo の、現在ブランチの Actions run を並べるパネル。行をクリックすると詳細（job と失敗した step）を開く。取り直しは ↻ ボタンだけ。`gh` CLI を実行する。いまは `right-sidebar` のボタンとこの repo の `my-layout` から外していて表示されない（戻すには `mods/right-sidebar/main.js` の `PANELS` と `route` に `ci` を、layout の `right-sidebar` の stack に子を足す） |
| [right-sidebar-local](mods/right-sidebar-local/) | フォーカス中の terminal がいる repo の `.local` 配下の Markdown（更新の新しい順に 20 件）と `.local/charts` 配下のグラフ定義（JSON）と `.local/diagrams` 配下の Mermaid の図（`.mmd`）を Docs / Charts / Diagrams のタブで並べるパネル。Docs の検索バーは `.local` 配下の全 Markdown をパスで絞り込む（空白区切りの語をすべて含むもの）。`.deleted` という名前のフォルダ（local projects が片付けた thread を移す `threads/.deleted/`）の下は、Docs / Charts / Diagrams のどれも探さない。行をクリックすると、Markdown で描いた本文かグラフを開く。Charts は `.local/charts/<名前>.json` に `{"type": "line" | "bar", "title": "…", "unit": "…", "labels": [...], "values": [...]}` を書くと、line は折れ線（last / max / min つき）、bar は横棒で描く（1 グラフ 1 系列）。定義が不正なら、どこが悪いかを詳細に出す。Diagrams は `.local/diagrams/<名前>.mmd` を同梱の [pele](https://github.com/obsidianmd/pele)（MIT）で SVG にし、パネルの幅に収まるよう組み直して描く（収まらない図は横にもスクロールする）。色はテーマに合わせる。構文エラーは行・列と該当箇所を出す。詳細の expand ⤢ で、window の大半を使う dialog に大きく描き直す（− / + で 50〜300% に拡大縮小、縦横にスクロール、close ✕ か Esc で閉じる）。描いた SVG は `~/.config/herdr-app/data/right-sidebar-local/diagrams/<中身のハッシュ>.svg` に書き出して表示し、新しいものから 50 個だけ残す。pele は `package.json` で版を固定して pnpm で入れ、`pnpm install` の postinstall（`pnpm run vendor`）が `node_modules` から mod の中へ `pele.js` と `pele.LICENSE` を写す（Herdr は mod の中でも `node_modules` の bare specifier を解決できないため。写しは git に入れない）。テストは `pnpm -C mods/right-sidebar-local test`（写しが無い・`node_modules` の版と違うときも落ちる）。手元のマシンの `.local` は変更を監視して即時に一覧を更新し、別マシンの `.local` は ↻ ボタンと herdr のタブを移ったときに読み直す |
| [my-agents](mods/my-agents/) | 同梱の `agents` mod（サイドバーの Agents 欄）を `mod.clone` で複製し、`spaces` mod の機能を取り込んで Spaces 欄と Agents 欄を 1 つのツリーにしたもの。space の行の下に、agent ごとの行（agent のアイコン＋pane 名）と、agent のいないタブの行（プログラムのアイコン＋タブ名）をタブ順に並べる。space の行はクリックで切り替え、ドラッグで並べ替え、右クリックでメニュー、シェブロンで折りたたむ。ブランチと ahead/behind の表示、worktree の space を親 repo の下に置く動きは `spaces` と同じ。ピン留めした agent は一番上の Pinned に移る。agent の行の下には、その agent が `hc run` で起動した子の行を並べる。子の行は agent のアイコンか行の右のシェブロンで畳める。子の行を押すと、その terminal の画面を重ねて開く（`terminal.peek`）。claude の子は、`~/.config/local-projects/herdr-viewer.txt` に mod の名前（`my-chat`）を 1 行で書いてあれば、terminal の画面の代わりにその mod を window に重ねて開く（local projects の一覧の行と同じファイル・同じ読み方。下の「my-chat を開く」）。畳んでいても Needs you（許可待ちか error）の子は行に出し、Needs you でなくなると畳みに戻る。畳んだシェブロンの横の数は、まだ隠れている子の数で、その中でいちばん急ぐ状態の色で出す。local projects の coordinator の行（動いている子の terminal の作業フォルダか、その 1 つ上・2 つ上のフォルダの `project.json` の `coordinator.terminal` がその agent のもの）は、子の数の代わりに、その project の thread を一覧のタブ（要対応・作業中・待ち・対応完了）ごとに数えた数を `0/0/0/6` の形で出し、hover で各数の意味を出す。この数の色は、隠れている子のいちばん急ぐ状態の色に加え、要対応が 1 以上なら blocked の色（赤）まで上げる（coordinator が `bin/ask` で立てた質問だけの行は terminal を持たず子にいないので、子の状態だけでは要対応が色に出ない）。数は `project.json` の `coordinator.bin` にある `pj` の `pj ls <project のフォルダ> --json` の `tabs` を、鍵の順にそのまま出す（my-agents の側で数え直さないので、一覧のタブの件数と同じになる）。`pj ls` の `watch` のフォルダの変化と、その下の terminal の変化で読み直す。`pj` が無い・失敗した・出力を読めないときは、数の代わりに「?」を出し、hover に理由を出す。local projects の thread が needs-you か blocked を報告して手が空いている子（一覧の要対応）は、行の右に blocked の色の点を出し、畳みの数では作業中の黄より先にその色にする。Needs you ではないので、畳みには隠れ、通知もしない。子の行の名前は、terminal の名前・テンプレート名が無ければ、program が出した terminal の題名（local projects の thread なら `<project>/<id> <題名>`）を使う。題名の行頭の `<語>/` は、その語が親の agent の行の名前に 1 語として出ているとき（親が `project:pj-mod` で題名が `pj-mod/t009 …`）は落とす。全文は hover で出す。claude の行（agent の行と子の行）は、左のアイコンの横に prompt cache が cold になるまでの残りを丸で出す。cold の時刻は「claude が working を抜けた時刻 + 1 時間」で推定し（working を抜けた時刻は、mod が動いている間なら hc の `turn` が増えたのを見た時刻、mod が動く前に抜けていた claude なら `hc get` の `status_ms`。mod の `terminals()` の `status_ms` は app の起動時の値のまま更新されないので使わない）、残り 45 分超は ●、30 分超は ◕、15 分超は ◑、0 分超は ◔、cold は ◯、working 中は ●。時刻がまだ分からない行（`hc get` の答え待ちか失敗）は ? で、hover に残りの分と時刻の出どころ（失敗ならその理由）を出す。claude でない行と、まだ要求していない claude は、丸を出さず幅だけ空ける。狭めた sidebar では出さない。`spaces` にあるマシン別の見出しと再接続は持たない。この repo の `my-layout` から使う。テストは `node --test mods/my-agents/tests/label.test.mjs mods/my-agents/tests/kids.test.mjs mods/my-agents/tests/cache.test.mjs mods/my-agents/tests/coordinator.test.mjs mods/my-agents/tests/viewer.test.mjs` |
| [permission-notify](mods/permission-notify/) | agent が許可待ち（Herdr の「Needs you」）になったら macOS の通知を出す。対象は `my-agents` の一覧と同じ（pane を持つ agent は `agents()` の `blocked`、一覧の agent の子孫で pane を持たない terminal は `blocked` か `error`）。Needs you でなかった agent が Needs you になったときに 1 回だけ出す。mod が最初に見た状態と、途中で初めて見えた agent は覚えるだけにする（herdr-app の起動や読み直しで一斉に鳴らさない）。Herdr の window が前面でその terminal にフォーカスがあるときは出さない。通知は `terminal-notifier` で出し、音は付けない（herdr-app 本体の音と toast はそのまま）。押すと Herdr が前に出て、pane を持つ agent はその pane へ移り（`pane.focus`）、pane を持たない子は親の agent の pane へ移ってから重ねて開く（`terminal.peek`）。`terminal-notifier` や `herdr-app` が見つからなければ、herdr-app の画面内の通知で知らせる。画面には何も描かないので、layout に小さな block として置く（この repo の `my-layout` はタブ行の右端に幅 1px で置く）。`brew install terminal-notifier` が要る。`permission-notify.close-tab` 命令（この repo の `keys.json` が my-layout の ⌘W に割り当てる）も受ける。フォーカス中のタブの terminal が全部、親が動いている子（peek の keep などでタブにした `hc run` の子。local projects の thread など）なら、閉じずに親の下へ戻す（`terminal.park`。pane の右クリックメニューの「Send back to <親>」と同じ）。herdr-app ではタブを閉じると中の terminal が終わり、thread が止まるため。子でない terminal を含むタブ・terminal の無いタブは、これまでの ⌘W と同じく閉じる（`tab.close`）。mod 宛ての命令は表に出ている写しにしか届かないので、⌘B で隠せる sidebar の `my-agents` ではなく、隠れないタブ行のこの mod で受ける。テストは `node --test mods/permission-notify/tests/notice.test.mjs mods/permission-notify/tests/close-tab.test.mjs` |
| [my-chat](mods/my-chat/) | claude の terminal の会話を、TUI の代わりにチャットの画面で読み書きするパネル。claude は terminal の TUI のまま動かし（local projects の thread・coordinator も起動の仕方を変えない）、この mod は会話の記録（`<claude の設定フォルダ>/projects/…/<会話の id>.jsonl`）を読んで描き、入力は `hc send` でその terminal へ送る。画面は [AI Elements](https://ai-sdk.dev/elements) の部品に寄せる（右寄せの吹き出しの入力、吹き出しなしの応答、押すと開く「Thought for N seconds」、Parameters と Result を持つ tool のカード、角の丸い入力欄）。会話は AI SDK の `UIMessage`（`text` / `reasoning` / `dynamic-tool` の parts）の形で mod に渡す。記録は block ごとに書かれるので、応答は 1 文字ずつではなく block ごとに出る。claude が答えを待っている間（許可の確認など）は入力欄の上に知らせを出し、答えるのは TUI（`TUI で答える ↗`。`terminal.peek`）で行う。作業中に送った入力は、会話に入るまで薄い吹き出しで末尾に出す。pane・タブのほか、window に重ねた dialog としても開ける（`openOverlay`。そのときはヘッダに `タブで開く` と `close ✕` を出し、`TUI ↗` は自分を閉じてから TUI を開く）。■ は claude を止める（`hc keys <番号> escape`）。会話の特定は、claude 自身の登録（`sessions/<pid>.json`。`/clear` や `/resume` で会話が替わっても追える）、起動の引数の `--session-id` / `--resume`、作業フォルダのいちばん新しい記録（ヘッダに「会話は推定」と出す）の順。設定フォルダは、作業フォルダの上の `project.json` の `claudeConfigDir`（local projects の project）、`CLAUDE_CONFIG_DIR`、`MY_CHAT_CLAUDE_CONFIG_DIRS`（`:` 区切り）、`~/.claude` の順に探す。前面が claude でない terminal には送らない（シェルに本文を打たせないため）。本体は `src/` の TypeScript（bun で動かす。依存なし）で、mod は `bin/my-chat`（bun を探して本体を起動する bash）を `exec` で呼ぶ。読み直しは作業中 0.7 秒・ほかは 3 秒ごとで、記録が変わっていなければ本文を省く。1 回に読むのは記録の末尾 3 MB・新しい 40 件で、`前の会話を読む` で倍にする。tool の出力は 8000 字で切る。[bun](https://bun.sh) が要る（PATH に無ければ `~/.bun/bin`・`/opt/homebrew/bin`・`/usr/local/bin` か `MY_CHAT_BUN`）。テストは `bun test mods/my-chat/tests` |

## 右サイドバーのパネルを足すとき

`right-sidebar-github` / `right-sidebar-ci` / `right-sidebar-local` は、同じ内容の `common.js`（repo ごとの取得結果と herdr のタブごとの表示の記憶、詳細の開閉、命令の受け取り）を 1 部ずつ持つ。Herdr は mod フォルダの外を import できないためで、直すときは 3 部とも同じ内容にする。

パネルを足すには、`common.js` を持つ mod フォルダを作り、`mods/right-sidebar/main.js` の `PANELS` と `route` に行き先を足し、layout の `right-sidebar` の stack に子を足す。

## my-chat を開く

```sh
~/.config/herdr-app/mods/my-chat/bin/my-chat open t12        # terminal t12 の会話を、右に分割して開く
~/.config/herdr-app/mods/my-chat/bin/my-chat open t12 --tab  # 新しいタブに開く
~/.config/herdr-app/mods/my-chat/bin/my-chat open            # 番号を省くと、このコマンドを呼んだ terminal（HC_TERMINAL_ID）
herdr-app do pane.split --direction right --mod my-chat      # terminal を渡さずに開くと、動いている terminal の一覧から選ぶ
```

mod の props は `{"terminal": "<hc の番号>"}`。ほかの mod や script から開くときも、この props を付けて `pane.split` / `tab.new` / `openOverlay` に `my-chat` を渡す。

local projects の thread と、sidebar（`my-agents`）の claude の子の行から開くには、画面を開く mod に `my-chat` を選ぶ。

```sh
mkdir -p ~/.config/local-projects
echo my-chat > ~/.config/local-projects/herdr-viewer.txt
```

| 入口 | 選ぶ前 | 選んだ後 |
|---|---|---|
| local projects の一覧の行・「画面」のボタン | terminal の画面を重ねて開く（`terminal.peek`） | my-chat を window に重ねて開く |
| `my-agents` の claude の子の行 | 同上 | 同上 |
| `pj attach <project> <id>`（Herdr アプリの terminal の中） | `hc attach` で、呼んだ terminal に画面を出す | my-chat のタブ（`my-chat · <番号>`）に開く |

ファイルを消すか、行を `#` で始めれば元に戻る。押すたびに読むので、Herdr の再起動は要らない。一覧と `pj attach` の側は local-projects が持つ（[thread の一覧](https://github.com/ishiyu/local-projects/blob/main/docs/reference/list.md) の「thread の画面を開く mod」）。`hc attach` を手で打ったときは、これまでどおり terminal に画面を出す。
