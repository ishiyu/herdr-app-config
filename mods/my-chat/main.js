// claude の terminal の会話を、TUI の代わりにチャットの画面で読み書きする mod。
// claude は terminal の TUI のまま動かし（local projects の thread・coordinator もそのまま）、この mod は会話の記録を読んで描き、
// 入力は hc send でその terminal へ送る。記録の読み取り・会話の特定・送信は bin/my-chat（本体は src/ の TypeScript、bun）が持ち、
// ここは描くだけにする。開く terminal は props の terminal（hc の番号）で受け、無ければ一覧から選ぶ。
// pane・タブのほか、window に重ねた dialog（openOverlay）としても開ける（local projects の一覧と my-agents の行がそう開く）
import { View, div, svg } from "gpui-kit";
import * as base from "gpui-base";
import { exec, props, terminals, theme, appHome, run, closeOverlay } from "herdr";
import { proseChunks, toolLabel, toolInputMarkdown, reasoningLabel, userText, stillPending, foldedLines, fence } from "./view.js";

const { v_flex, h_flex, TextView, TextareaState, Textarea } = base;

// claude が作業中の間と、止まっている間の、記録を読み直す間隔（ms）
const POLL_WORKING = 700;
const POLL_IDLE = 3000;
// 本文の列の幅の上限（px）
const COLUMN = 820;
// 入力欄の Enter に割り当てる action と、その key context
const ENTER = "my_chat_enter";
const PROMPT_CONTEXT = "MyChatPrompt";
// 1 回に読む会話の数と記録の末尾の大きさ。「前の会話を読む」で倍にする
const LIMIT = 40;
const BYTES = 3_000_000;

const bin = () => `${appHome()}/mods/my-chat/bin/my-chat`;
const icon = (name, size, color) => svg(`mods/my-chat/icons/${name}.svg`).size(size).flex_none().text_color(color);
const chevron = (open, color) => svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(11).flex_none().text_color(color);

// bin/my-chat の結果（stdout の JSON 1 つ）。読めなければ失敗の形にそろえる
function parse(r) {
  try {
    return JSON.parse(r.stdout);
  } catch {
    return { ok: false, error: (r.stderr || r.stdout || `exit ${r.code}`).trim().slice(0, 300) };
  }
}

export default class MyChat extends View {
  init(initial, cx) {
    this.address = initial?.terminal ?? props()?.terminal ?? null;
    // 開く terminal を props で受けたか（受けていなければ、一覧へ戻るボタンを出す）
    this.fixed = this.address !== null;
    // window に重ねて開かれたときの overlay の id（閉じるのに使う）。pane・タブなら null
    this.overlay = initial?.overlay ?? props()?.overlay ?? null;
    this.reset();
    this.input = TextareaState.new({ placeholder: "claude へのメッセージ" });
    this.input.set_auto_grow(1, 8);
    // ScrollHandle は古い Herdr に無い。無ければ末尾を追わない
    this.scroll = base.ScrollHandle ? base.ScrollHandle.new() : null;
    this.ticks = 0;
    // 複数行の入力欄は Enter で改行するので、Enter を送信に割り当てる（Shift+Enter は改行のまま）。
    // 入力欄（Input）の深さに割り当てると、かな漢字変換の確定の Enter は入力欄が先に受ける
    cx.bind_keys([{ keystroke: "enter", action: ENTER, context: `${PROMPT_CONTEXT} > Input` }]);
    cx.timer.every(350, (cx) => this.tick(cx));
    this.refresh(cx);
  }

  // 開く terminal を替えたときに、前の会話の表示を捨てる
  reset() {
    this.terminal = null;
    this.session = null;
    this.reason = null;
    this.messages = [];
    this.blocked = new Set();
    this.older = false;
    this.stamp = null;
    this.error = null;
    this.limit = LIMIT;
    this.bytes = BYTES;
    this.open = new Set();
    this.busy = false;
    this.asked = 0;
    this.sending = false;
    // 送信・停止の失敗（{ text, until }）。読み直しで消えないよう、until までは出し続ける
    this.failed = null;
    this.pending = [];
    this.follow = true;
    this.shown = null;
  }

  tick(cx) {
    if (this.address === null) {
      // 一覧は terminals() を描くたびに読むだけなので、1.4 秒ごとに描き直す
      if (++this.ticks % 4 === 0) cx.notify();
      return;
    }
    const wait = this.terminal?.status === "working" || this.sending || this.pending.length > 0 ? POLL_WORKING : POLL_IDLE;
    if (Date.now() - this.asked >= wait) this.refresh(cx);
  }

  refresh(cx) {
    if (this.busy || this.address === null) return;
    this.busy = true;
    this.asked = Date.now();
    const address = this.address;
    cx.spawn(async (cx) => {
      let out;
      try {
        const args = ["snapshot", address, "--limit", String(this.limit), "--bytes", String(this.bytes)];
        if (this.stamp !== null) args.push("--if-changed", this.stamp);
        out = parse(await exec(bin(), args, { timeout: 20000 }));
      } catch (e) {
        out = { ok: false, error: String(e?.message ?? e) };
      }
      this.busy = false;
      this.asked = Date.now();
      // 待っている間に別の terminal へ替えていたら捨てる
      if (address !== this.address) return;
      if (this.apply(out)) cx.notify();
    });
  }

  // snapshot の結果を取り込む。画面が変わるなら true（描き直しは window 全体に及ぶので、変わったときだけにする）
  apply(out) {
    const before = `${this.stamp}|${this.terminal?.state}|${this.terminal?.status}|${this.terminal?.claude}|${this.error}|${this.pending.length}`;
    if (!out.ok) {
      this.error = out.error ?? "読めませんでした";
    } else {
      this.error = this.failed && this.failed.until > Date.now() ? this.failed.text : null;
      this.terminal = out.terminal;
      this.stamp = out.stamp;
      if (!out.unchanged) {
        this.session = out.session ?? null;
        this.reason = out.reason ?? null;
        this.messages = out.messages ?? [];
        this.blocked = new Set(out.pending ?? []);
        this.older = Boolean(out.older);
      }
      this.pending = stillPending(this.pending, this.messages, Date.now());
    }
    return before !== `${this.stamp}|${this.terminal?.state}|${this.terminal?.status}|${this.terminal?.claude}|${this.error}|${this.pending.length}`;
  }

  select(address, cx) {
    this.address = address;
    this.reset();
    this.refresh(cx);
    cx.notify();
  }

  send(cx) {
    const text = this.input.value().trim();
    if (text === "" || this.sending || this.address === null) return;
    const entry = { text, at: Date.now() };
    const address = this.address;
    this.sending = true;
    this.failed = null;
    this.error = null;
    this.pending.push(entry);
    this.follow = true;
    this.input.set_value("");
    cx.notify();
    cx.spawn(async (cx) => {
      let out;
      try {
        // hc send は相手の入力欄に人の書きかけがあると待つので、長めに待つ
        out = parse(await exec(bin(), ["send", address, text], { timeout: 100000 }));
      } catch (e) {
        out = { ok: false, error: String(e?.message ?? e) };
      }
      this.sending = false;
      if (!out.ok) {
        // 送れなかった本文は、入力欄が空のままなら戻す
        this.pending = this.pending.filter((p) => p !== entry);
        this.fail(out.error ?? "送れませんでした");
        if (this.input.value() === "") this.input.set_value(text);
      }
      this.asked = 0;
      cx.notify();
    });
  }

  // claude を止める（TUI の Esc）
  stop(cx) {
    const address = this.address;
    cx.spawn(async (cx) => {
      let out;
      try {
        out = parse(await exec(bin(), ["keys", address, "escape"], { timeout: 20000 }));
      } catch (e) {
        out = { ok: false, error: String(e?.message ?? e) };
      }
      if (!out.ok) this.fail(out.error ?? "止められませんでした");
      this.asked = 0;
      cx.notify();
    });
  }

  fail(text) {
    this.failed = { text, until: Date.now() + 15000 };
    this.error = text;
  }

  // TUI を重ねて開く。自分が重ねて開かれているときは、先に自分を閉じる（重ねた上に重ねない）
  tui() {
    const address = this.address;
    if (this.overlay !== null) closeOverlay(this.overlay);
    run("terminal.peek", { terminal: address });
  }

  // 重ねて開いた会話を、閉じても残るタブに開き直す
  keep() {
    run("tab.new", { name: `chat ${this.address}`, mod: "my-chat", props: { terminal: this.address } });
    closeOverlay(this.overlay);
  }

  toggle(id, cx) {
    this.open.has(id) ? this.open.delete(id) : this.open.add(id);
    cx.notify();
  }

  // 一覧が末尾まで送られているか。分からなければ末尾にいるとみなす
  atEnd() {
    try {
      const o = this.scroll.offset(), v = this.scroll.viewport_size(), c = this.scroll.content_size();
      return o.y + v.height >= c.height - 24;
    } catch {
      return true;
    }
  }

  button(id, label, t, onClick) {
    return h_flex().id(id).h(22).px(8).flex_none().items_center().rounded(6).text_size(11.5).text_color(t.muted).cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(onClick).child(label);
  }

  // code や出力の枠。長いものは枠の中でスクロールする
  well(id, markdown, t) {
    return div().id(id).w_full().max_h(320).overflow_y_scrollbar().px(10).py(6).rounded(6).bg(t.background).border_1().border_color(t.border)
      .text_size(12).child(TextView.markdown(`${id}-text`, markdown).selectable());
  }

  label(text, t) {
    return div().text_size(10.5).font_semibold().text_color(t.dim).child(text);
  }

  // AI Elements の Tool: 見出し（tool の名前・1 行の説明・状態）と、開くと出る Parameters / Result
  tool(part, t) {
    const id = `tool-${part.toolCallId}`;
    const open = this.open.has(id);
    const waiting = part.state === "input-available";
    const asks = waiting && this.terminal?.status === "blocked" && this.blocked.has(part.toolCallId);
    const failed = part.state === "output-error";
    const state = asks
      ? div().flex_none().px(6).h(18).rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).flex().items_center().child("許可待ち")
      : waiting
        ? svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)
        : icon(failed ? "x" : "check", 13, failed ? t.ansi1 : t.ansi2);
    const head = h_flex().id(id).w_full().h(32).px(10).gap(8).items_center().cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => this.toggle(id, cx))
      .child(icon("wrench", 13, t.dim))
      .child(div().flex_none().max_w(260).truncate().text_size(12.5).font_semibold().text_color(t.foreground).child(toolLabel(part.toolName)))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(part.title))
      .child(state)
      .child(chevron(open, t.dim));
    const card = v_flex().w_full().rounded(8).overflow_hidden().border_1().border_color(asks ? t.blocked : failed ? t.ansi1 + "73" : t.border).child(head);
    if (!open) return card;
    const body = v_flex().w_full().px(10).pb(10).pt(4).gap(6).border_t(1).border_color(t.border)
      .child(this.label("PARAMETERS", t))
      .child(this.well(`${id}-in`, toolInputMarkdown(part), t))
      .when(part.output !== null, (el) => el
        .child(this.label(failed ? "ERROR" : "RESULT", t))
        .child(this.well(`${id}-out`, fence(part.output === "" ? "（出力なし）" : part.output), t)))
      .when(part.truncated, (el) => el.child(div().text_size(11).text_color(t.dim).child("長い部分は切り詰めています。全文は TUI で読めます")));
    return card.child(body);
  }

  // AI Elements の Reasoning: 「Thought for N seconds」を押すと本文が開く。本文が記録に無ければ見出しだけ
  reasoning(part, id, t) {
    const label = reasoningLabel(part);
    if (label === null) return null;
    const has = part.text.trim() !== "";
    const open = has && this.open.has(id);
    const head = h_flex().id(id).gap(6).items_center().text_size(12).text_color(t.muted)
      .child(icon("spark", 12, t.dim))
      .child(div().child(label))
      .when(has, (el) => el.cursor_pointer().hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => this.toggle(id, cx)).child(chevron(open, t.dim)));
    if (!open) return head;
    return v_flex().w_full().gap(4).child(head)
      .child(div().w_full().pl(10).border_l(2).border_color(t.border).text_size(12.5).text_color(t.muted).child(TextView.markdown(`${id}-text`, part.text).selectable()));
  }

  // 会話の外の知らせ（/clear などのコマンド・要約・中断・エラー）。中央に小さく出す
  notice(message, t) {
    const n = message.parts[0].data;
    const color = n.kind === "error" ? t.ansi1 : t.dim;
    const text = n.text.length > 400 ? `${n.text.slice(0, 400)}…` : n.text;
    return h_flex().w_full().gap(10).items_center()
      .child(div().flex_1().h(1).bg(t.border))
      .child(div().flex_shrink(1).min_w(0).max_w("80%").text_size(11.5).text_color(color).child(text))
      .child(div().flex_1().h(1).bg(t.border));
  }

  // 文字のままの本文。Markdown として解釈させない（人の入力の # や < > をそのまま出す）ため、行ごとに描く
  plain(text) {
    return v_flex().w_full().children(text.split("\n").map((line) => (line === "" ? div().h(8) : div().w_full().child(line))));
  }

  // AI Elements の Message（user）: 右寄せの吹き出し。長い入力と、人ではない出どころの入力は畳む
  user(message, t, quiet = false) {
    const id = `user-${message.id}`;
    const text = userText(message);
    const folded = this.open.has(id) ? null : foldedLines(text);
    const meta = [
      message.metadata.origin && message.metadata.origin !== "human" ? message.metadata.origin : null,
      message.metadata.queued ? "作業中に届いた入力" : null,
      message.metadata.images ? `画像 ${message.metadata.images} 枚` : null,
      quiet ? "送信済み。会話に入るのを待っています" : null,
    ].filter(Boolean).join(" · ");
    const bubble = v_flex().max_w("85%").px(14).py(9).gap(4).rounded(14).bg(t.raised).text_size(13).text_color(t.foreground)
      .when(quiet, (el) => el.opacity(0.6))
      .child(this.plain(folded ?? text))
      .when(folded !== null || this.open.has(id), (el) => el.child(
        div().id(id).text_size(11.5).text_color(t.muted).cursor_pointer().hover((s) => s.text_color(t.foreground))
          .on_click((_e, cx) => this.toggle(id, cx)).child(folded !== null ? "すべて表示 ▾" : "畳む ▴")));
    return v_flex().w_full().gap(3)
      .when(meta !== "", (el) => el.child(h_flex().w_full().justify_end().child(div().text_size(10.5).text_color(t.dim).child(meta))))
      .child(h_flex().w_full().justify_end().child(bubble));
  }

  // AI Elements の Message（assistant）: 吹き出しなしで、本文・Reasoning・Tool を出た順に並べる
  assistant(message, t) {
    const parts = [];
    message.parts.forEach((part, i) => {
      const id = `${message.id}-${i}`;
      if (part.type === "text") {
        proseChunks(part.text).forEach((chunk, n) => parts.push(div().w_full().text_size(13).child(TextView.markdown(`text-${id}-${n}`, chunk).selectable())));
      } else if (part.type === "reasoning") {
        const el = this.reasoning(part, `reasoning-${id}`, t);
        if (el !== null) parts.push(el);
      } else if (part.type === "dynamic-tool") {
        parts.push(this.tool(part, t));
      }
    });
    return v_flex().w_full().gap(8).children(parts);
  }

  message(message, t) {
    if (message.role === "user") return this.user(message, t);
    if (message.role === "assistant") return this.assistant(message, t);
    return this.notice(message, t);
  }

  // 本文の列を中央に置いた 1 行。一覧の直下の子にする（ScrollHandle が送れるのは直下の子だけ）
  row(child) {
    return h_flex().w_full().flex_none().justify_center().px(16).pb(16).child(v_flex().w_full().max_w(COLUMN).child(child));
  }

  conversation(t) {
    const rows = [];
    if (this.older) {
      rows.push(this.row(h_flex().w_full().justify_center().child(this.button("older", "前の会話を読む", t, (_e, cx) => {
        this.limit *= 2;
        this.bytes *= 2;
        this.follow = false;
        this.asked = 0;
        this.refresh(cx);
      }))));
    }
    if (this.messages.length === 0 && this.pending.length === 0) {
      const text = this.terminal?.state === "gone" ? "この terminal はもうありません"
        : this.reason ?? (this.session ? "まだ会話がありません" : this.error ? "" : "読み込み中…");
      rows.push(this.row(div().w_full().py(24).text_size(13).text_color(t.dim).child(text)));
    }
    for (const m of this.messages) rows.push(this.row(this.message(m, t)));
    this.pending.forEach((p, i) => rows.push(this.row(this.user({ id: `pending-${p.at}-${i}`, parts: [{ type: "text", text: p.text }], metadata: {} }, t, true))));
    if (this.terminal?.status === "working") {
      rows.push(this.row(h_flex().gap(8).items_center().text_size(12).text_color(t.muted)
        .child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900))
        .child(div().child("Working…"))));
    }
    // 末尾の印。ここへ送ると、いちばん新しい出力が見える
    rows.push(div().h(4).w_full().flex_none());

    // 新しい内容が来たときだけ末尾へ送る（人が上へ戻して読んでいる間は動かさない）
    const now = `${this.stamp}:${this.pending.length}:${this.terminal?.status}`;
    if (this.scroll && this.follow && this.shown !== now) this.scroll.scroll_to_item(rows.length - 1);
    this.shown = now;

    let list = v_flex().id("conversation").flex_1().min_h(0).w_full().pt(16).overflow_y_scrollbar();
    if (this.scroll) {
      list = list.track_scroll(this.scroll).on_scroll_wheel((_e, cx) => {
        // 送った後の位置は次の描画まで分からないので、少し待ってから見る
        cx.timer.after(60, (cx) => {
          const end = this.atEnd();
          if (end !== this.follow) {
            this.follow = end;
            cx.notify();
          }
        });
      });
    }
    return v_flex().relative().flex_1().min_h(0).w_full().child(list.children(rows))
      .when(Boolean(this.scroll) && !this.follow, (el) => el.child(
        h_flex().id("latest").absolute().bottom(8).right(24).size(28).items_center().justify_center().rounded(14).border_1().border_color(t.border).bg(t.chrome)
          .cursor_pointer().hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => {
            this.follow = true;
            this.shown = null;
            cx.notify();
          })
          .child(icon("arrow-down", 14, t.muted))));
  }

  header(t) {
    const term = this.terminal;
    const color = term?.status === "working" ? t.working : term?.status === "blocked" ? t.blocked : t.dim;
    const sub = [term?.status || term?.state, this.session ? this.session.id.slice(0, 8) : null, this.session?.guessed ? "会話は推定" : null].filter(Boolean).join(" · ");
    return h_flex().w_full().h(34).flex_none().px(12).gap(8).items_center().bg(t.chrome).border_b(1).border_color(t.border)
      .child(div().size(8).flex_none().rounded(4).bg(color))
      .child(div().flex_shrink(1).min_w(0).truncate().text_size(12.5).font_semibold().text_color(t.foreground).child(term?.name || this.address))
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(sub))
      .when(!this.fixed, (el) => el.child(this.button("pick", "一覧", t, (_e, cx) => this.select(null, cx))))
      .child(this.button("tui", "TUI ↗", t, () => this.tui()))
      .when(this.overlay !== null, (el) => el
        .child(this.button("keep", "タブで開く", t, () => this.keep()))
        .child(this.button("close", "close ✕", t, () => closeOverlay(this.overlay))));
  }

  // AI Elements の PromptInput: 角の丸い枠に入力欄、下の段に手引きと送信ボタン
  prompt(t) {
    const term = this.terminal;
    const can = Boolean(term?.claude);
    const working = term?.status === "working";
    const hint = this.error ? this.error
      : !term ? ""
      : !can ? "この terminal の前面で claude が動いていないので送れません"
      : this.sending ? "送信中…"
      : working ? "作業中。送った入力は、区切りで claude に届きます"
      : "Enter で送信 · Shift+Enter で改行";
    const round = (id, name, bg, fg, onClick) => h_flex().id(id).size(26).flex_none().items_center().justify_center().rounded(13).bg(bg).cursor_pointer()
      .hover((s) => s.bg(t.muted)).on_click(onClick).child(icon(name, 14, fg));
    const box = v_flex().id("prompt").key_context(PROMPT_CONTEXT).on_action(ENTER, (_e, cx) => this.send(cx))
      .w_full().rounded(14).border_1().border_color(t.border).bg(t.chrome)
      .child(Textarea.new(this.input).w_full().px(12).pt(10).pb(4).text_size(13).text_color(t.foreground))
      .child(h_flex().w_full().px(8).pb(8).gap(8).items_center()
        .child(div().flex_1().min_w(0).truncate().pl(4).text_size(11).text_color(this.error ? t.ansi1 : t.dim).child(hint))
        .when(working && can, (el) => el.child(round("stop", "square", t.hover, t.foreground, (_e, cx) => this.stop(cx))))
        .child(round("send", "arrow-up", can ? t.foreground : t.hover, can ? t.background : t.dim, (_e, cx) => this.send(cx))));
    const blocked = term?.status === "blocked"
      ? h_flex().w_full().mb(8).px(12).h(34).gap(8).items_center().rounded(10).bg(t.blocked + "1f").border_1().border_color(t.blocked + "73")
          .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).child("claude があなたの答えを待っています（許可の確認など）"))
          .child(this.button("answer", "TUI で答える ↗", t, () => this.tui()))
      : null;
    return h_flex().w_full().flex_none().justify_center().px(16).pb(12).pt(4)
      .child(v_flex().w_full().max_w(COLUMN).children(blocked ? [blocked, box] : [box]));
  }

  // 開く terminal を選ぶ一覧。動いている terminal を、claude のものを先に並べる
  picker(t) {
    const live = terminals().filter((k) => k.state === "live");
    const isClaude = (k) => k.program?.key === "claude" || k.app === "claude-code" || k.report?.app === "claude-code";
    live.sort((a, b) => Number(isClaude(b)) - Number(isClaude(a)));
    const rows = live.map((k) => h_flex().id(`pick-${k.address}`).w_full().h(34).px(12).gap(10).items_center().rounded(8).cursor_pointer()
      .hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.select(k.address, cx))
      .child(div().flex_none().w(64).truncate().text_size(11.5).text_color(isClaude(k) ? t.foreground : t.dim).child(k.program?.name ?? ""))
      .child(div().flex_shrink(1).min_w(0).truncate().text_size(13).text_color(t.foreground).child(k.name || k.title || k.address))
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(k.cwd ?? "")));
    return v_flex().size_full().bg(t.background).items_center()
      .child(v_flex().id("picker").w_full().max_w(COLUMN).flex_1().min_h(0).px(16).py(16).gap(2).overflow_y_scrollbar()
        .child(div().pb(8).text_size(13).font_semibold().text_color(t.foreground).child("チャットで開く terminal"))
        .when(rows.length === 0, (el) => el.child(div().text_size(13).text_color(t.dim).child("動いている terminal がありません")))
        .children(rows));
  }

  render() {
    const t = theme();
    if (this.address === null) return this.picker(t);
    return v_flex().size_full().bg(t.background).text_color(t.foreground)
      .child(this.header(t))
      .child(this.conversation(t))
      .child(this.prompt(t));
  }
}
