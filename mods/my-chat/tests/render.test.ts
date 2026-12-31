// main.js を、Herdr の API の代わりの偽物（どのメソッドも自分を返す部品）で動かし、描く経路で例外が出ないことだけを確かめる。
// 実際の見た目と、Herdr の API の名前が合っているかは、ここでは分からない（herdr-app check と目視で確かめる）
import { expect, mock, test } from "bun:test";

const calls: string[] = [];
const clicks = new Map<string, (e: unknown, cx: unknown) => void>();
function element(kind: string): unknown {
  let id = "";
  const el: unknown = new Proxy(function () {}, {
    get(_t, name: string) {
      if (name === "then") return undefined;
      return (...args: unknown[]) => {
        calls.push(`${kind}.${name}`);
        if (name === "id") id = String(args[0]);
        if (name === "on_click") clicks.set(id, args[0] as (e: unknown, cx: unknown) => void);
        if (name === "when" && args[0]) return (args[1] as (e: unknown) => unknown)(el);
        if (name === "hover") (args[0] as (e: unknown) => unknown)(el);
        return el;
      };
    },
  });
  return el;
}

const state = { value: "", execs: [] as string[][], result: {} as Record<string, unknown> };
const input = { set_auto_grow() {}, on() {}, value: () => state.value, set_value: (v: string) => void (state.value = v), focus() {} };

mock.module("gpui-kit", () => ({ View: class {}, div: () => element("div"), svg: () => element("svg") }));
mock.module("gpui-base", () => ({
  v_flex: () => element("v_flex"),
  h_flex: () => element("h_flex"),
  TextView: { markdown: () => element("TextView") },
  TextareaState: { new: () => input },
  Textarea: { new: () => element("Textarea") },
  ScrollHandle: { new: () => ({ scroll_to_item() {}, offset: () => ({ y: 0 }), viewport_size: () => ({ height: 10 }), content_size: () => ({ height: 10 }) }) },
}));
mock.module("herdr", () => ({
  exec: async (_bin: string, args: string[]) => {
    state.execs.push(args);
    return { code: 0, stdout: JSON.stringify(state.result), stderr: "" };
  },
  props: () => ({}),
  terminals: () => [{ address: "t1", state: "live", program: { key: "claude", name: "Claude Code" }, name: "thread", cwd: "/w" }, { address: "t2", state: "exited" }],
  theme: () => new Proxy({}, { get: () => "#000000" }),
  appHome: () => "/home/app",
  run: (...args: unknown[]) => void state.execs.push(["run", ...(args as string[])]),
  closeOverlay: (id: string) => void state.execs.push(["closeOverlay", id]),
}));

const { default: MyChat } = await import("../main.js");

// cx の偽物。spawn した処理は待てるように覚えておく
function context() {
  const jobs: Promise<unknown>[] = [];
  const cx = { notify() {}, bind_keys() {}, timer: { every() {}, after: (_ms: number, fn: (cx: unknown) => void) => fn(cx) }, spawn: (fn: (cx: unknown) => Promise<unknown>) => void jobs.push(fn(cx)) };
  return { cx, settle: async () => { while (jobs.length) await jobs.shift(); } };
}

const snapshot = {
  ok: true,
  terminal: { address: "t1", state: "live", status: "blocked", name: "thread", cwd: "/w", claude: true },
  session: { id: "11111111-1111-4111-8111-111111111111", file: "/f", configDir: "/c", guessed: true },
  stamp: "s1",
  older: true,
  pending: ["b"],
  messages: [
    { id: "m1", role: "user", parts: [{ type: "text", text: Array(30).fill("長い入力").join("\n") }], metadata: { at: "2026-01-01T00:00:00Z", origin: "peer", queued: true, images: 1 } },
    {
      id: "m2",
      role: "assistant",
      metadata: { at: null },
      parts: [
        { type: "reasoning", text: "考えた", durationMs: 3000 },
        { type: "reasoning", text: "", durationMs: 0 },
        { type: "text", text: "本文\n\n```js\nx\n```" },
        { type: "dynamic-tool", toolCallId: "a", toolName: "Bash", title: "ls", state: "output-error", input: { command: "ls" }, output: "", truncated: true },
        { type: "dynamic-tool", toolCallId: "b", toolName: "mcp__s__t", title: "", state: "input-available", input: {}, output: null, truncated: false },
      ],
    },
    { id: "m3", role: "system", parts: [{ type: "data-notice", data: { kind: "error", text: "x".repeat(500) } }], metadata: { at: null } },
  ],
};

test("terminal を選ぶ一覧から開き、会話・畳んだ部品・入力欄を例外なく描く", async () => {
  const { cx, settle } = context();
  const view = new MyChat();
  view.init({}, cx);
  view.render();
  expect([...clicks.keys()]).toEqual(["pick-t1"]);

  state.result = snapshot;
  clicks.get("pick-t1")!({}, cx);
  await settle();
  expect(state.execs.at(-1)).toEqual(["snapshot", "t1", "--limit", "40", "--bytes", "3000000"]);
  view.render();
  // 畳んだ部品を全部開いて、もう一度描く
  for (const id of ["user-m1", "reasoning-m2-0", "tool-a", "tool-b"]) clicks.get(id)!({}, cx);
  calls.length = 0;
  view.render();
  // Reasoning の本文 1、assistant の本文 1、開いた tool 2 つの Parameters と、結果のある tool の Result
  expect(calls.filter((c) => c === "TextView.selectable").length).toBe(5);

  // 変わっていない記録では描き直さない
  state.result = { ok: true, unchanged: true, terminal: snapshot.terminal, stamp: "s1" };
  expect(view.apply(state.result)).toBe(false);
  expect(view.apply({ ...state.result, terminal: { ...snapshot.terminal, status: "working" } })).toBe(true);
  view.render();

  // 送ると、会話に出るまで仮の吹き出しに残る。失敗したら本文を入力欄へ戻す
  state.value = " こんにちは ";
  state.result = { ok: true };
  view.send(cx);
  await settle();
  expect(state.execs.at(-1)).toEqual(["send", "t1", "こんにちは"]);
  expect(view.pending.map((p: { text: string }) => p.text)).toEqual(["こんにちは"]);
  expect(state.value).toBe("");
  view.render();
  state.value = "失敗する入力";
  state.result = { ok: false, error: "前面で claude が動いていない" };
  view.send(cx);
  await settle();
  expect(state.value).toBe("失敗する入力");
  expect(view.error).toBe("前面で claude が動いていない");
  expect(view.pending).toHaveLength(1);
  view.render();

  clicks.get("tui")!({}, cx);
  expect(state.execs.at(-1)).toEqual(["run", "terminal.peek", { terminal: "t1" }]);
  clicks.get("older")!({}, cx);
  await settle();
  expect(state.execs.at(-1)!.slice(0, 6)).toEqual(["snapshot", "t1", "--limit", "80", "--bytes", "6000000"]);
});

test("props で terminal を受けたら、一覧を出さずに開く。読めなければ理由を出す", async () => {
  const { cx, settle } = context();
  state.result = { ok: false, error: "bun が見つかりません" };
  const view = new MyChat();
  view.init({ terminal: "t7" }, cx);
  await settle();
  expect(view.address).toBe("t7");
  expect(view.error).toBe("bun が見つかりません");
  clicks.clear();
  view.render();
  expect(clicks.has("pick")).toBe(false);
  // pane・タブでは、閉じるボタンとタブで開くボタンを出さない
  expect(clicks.has("close") || clicks.has("keep")).toBe(false);
});

test("window に重ねて開かれたら、閉じる・タブで開き直す・TUI へ移る（自分を閉じてから）ボタンを出す", async () => {
  const { cx, settle } = context();
  state.result = snapshot;
  const view = new MyChat();
  view.init({ terminal: "t1", overlay: "o1" }, cx);
  await settle();
  clicks.clear();
  view.render();
  state.execs.length = 0;
  clicks.get("close")!({}, cx);
  clicks.get("keep")!({}, cx);
  clicks.get("answer")!({}, cx);
  expect(state.execs).toEqual([
    ["closeOverlay", "o1"],
    ["run", "tab.new", { name: "chat t1", mod: "my-chat", props: { terminal: "t1" } }],
    ["closeOverlay", "o1"],
    ["closeOverlay", "o1"],
    ["run", "terminal.peek", { terminal: "t1" }],
  ]);
});
