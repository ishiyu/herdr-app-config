import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INPUT_STRING_MAX, OUTPUT_MAX, parseTranscript, pendingTools, readTail, toolTitle } from "../src/transcript.ts";
import type { ToolPart } from "../src/types.ts";

let n = 0;
const base = () => ({ uuid: `u${++n}`, timestamp: `2026-01-01T00:00:${String(n).padStart(2, "0")}.000Z`, isSidechain: false });
const user = (content: unknown, extra: Record<string, unknown> = {}) => JSON.stringify({ parentUuid: null, ...base(), type: "user", message: { role: "user", content }, ...extra });
const assistant = (block: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ parentUuid: "p", ...base(), type: "assistant", message: { role: "assistant", model: "claude-x", content: [block] }, ...extra });
const result = (id: string, content: unknown, isError = false) => user([{ type: "tool_result", tool_use_id: id, content, is_error: isError }]);
const jsonl = (...lines: string[]) => `${lines.join("\n")}\n`;

test("人の入力から次の人の入力までの assistant の行を 1 つにまとめ、tool の結果を同じ tool に入れる", () => {
  const messages = parseTranscript(
    jsonl(
      user("最初の依頼", { origin: { kind: "human" } }),
      assistant({ type: "thinking", thinking: "" }, { thinkingDurationMs: 2400 }),
      assistant({ type: "text", text: "調べます。" }),
      assistant({ type: "tool_use", id: "t1", name: "Bash", input: { command: "ls -la\necho done", description: "一覧を見る" } }),
      result("t1", "a\nb"),
      assistant({ type: "tool_use", id: "t2", name: "Read", input: { file_path: "/a/b/c/d.ts" } }),
      result("t2", [{ type: "text", text: "中身" }, { type: "image", source: {} }], true),
      assistant({ type: "text", text: "終わりました。" }),
      user("次の依頼"),
      assistant({ type: "text", text: "はい。" }),
    ),
  );
  expect(messages.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant"]);
  expect(messages[0].metadata.origin).toBe("human");
  expect(messages[1].metadata.model).toBe("claude-x");
  expect(messages[1].parts.map((p) => p.type)).toEqual(["reasoning", "text", "dynamic-tool", "dynamic-tool", "text"]);
  expect(messages[1].parts[0]).toEqual({ type: "reasoning", text: "", durationMs: 2400 });
  const [bash, read] = messages[1].parts.filter((p): p is ToolPart => p.type === "dynamic-tool");
  expect(bash).toMatchObject({ toolName: "Bash", title: "一覧を見る", state: "output-available", output: "a\nb", truncated: false });
  expect(read).toMatchObject({ toolName: "Read", title: "…/c/d.ts", state: "output-error", output: "中身\n[画像]" });
});

test("claude が残した印は知らせにし、meta・sidechain・system-reminder は出さない", () => {
  const messages = parseTranscript(
    jsonl(
      user("<command-name>/clear</command-name>\n<command-message>clear</command-message>\n<command-args></command-args>"),
      user("<local-command-stdout>消しました</local-command-stdout>"),
      user("<local-command-caveat>…</local-command-caveat>", { isMeta: true }),
      user("裏の会話", { isSidechain: true }),
      user([{ type: "text", text: "<system-reminder>内部の知らせ</system-reminder>" }]),
      user("[Request interrupted by user for tool use]"),
      user("<task-notification><summary>ビルドが終わった</summary></task-notification>"),
      user("要約の本文", { isCompactSummary: true }),
      JSON.stringify({ ...base(), type: "system", subtype: "compact_boundary" }),
      JSON.stringify({ ...base(), type: "system", subtype: "stop_hook_summary" }),
      assistant({ type: "text", text: "API Error" }, { isApiErrorMessage: true }),
    ),
  );
  expect(messages.map((m) => m.role)).toEqual(Array(7).fill("system"));
  expect(messages.map((m) => (m.parts[0] as { data: { kind: string; text: string } }).data)).toEqual([
    { kind: "command", text: "/clear" },
    { kind: "command-output", text: "消しました" },
    { kind: "interrupted", text: "中断しました" },
    { kind: "task", text: "ビルドが終わった" },
    { kind: "compact", text: "ここまでの会話を要約しました" },
    { kind: "compact", text: "ここで会話を要約しました" },
    { kind: "error", text: "API Error" },
  ]);
});

test("作業中に届いた入力（queued_command）は、出どころ付きの user の入力にする", () => {
  const queued = (prompt: unknown, origin?: Record<string, unknown>) => JSON.stringify({ ...base(), type: "attachment", attachment: { type: "queued_command", prompt, ...(origin ? { origin } : {}) } });
  const messages = parseTranscript(jsonl(queued("途中の指示"), queued("<agent-message>報告</agent-message>", { kind: "peer" }), JSON.stringify({ ...base(), type: "attachment", attachment: { type: "date" } })));
  expect(messages.map((m) => [m.role, m.metadata.queued, m.metadata.origin])).toEqual([
    ["user", true, undefined],
    ["user", true, "peer"],
  ]);
});

test("会話に出さない種類の行と、JSON として読めない行は飛ばす", () => {
  const messages = parseTranscript(jsonl('{"type":"data-flow-records","records":[', '{"type":"api-request-route"}', "{壊れた行", user("読める入力"), '{"parentUuid":null,"type":"user","message":{"role":"user","content":"書きかけ'));
  expect(messages).toHaveLength(1);
  expect(messages[0].parts).toEqual([{ type: "text", text: "読める入力" }]);
});

test("長い出力と入力は切り、切ったことを残す。相手のいない tool の結果は捨てる", () => {
  const messages = parseTranscript(
    jsonl(
      result("前の窓の tool", "捨てる"),
      assistant({ type: "tool_use", id: "t1", name: "Write", input: { file_path: "/x.md", content: "あ".repeat(INPUT_STRING_MAX + 1) } }),
      result("t1", "x".repeat(OUTPUT_MAX + 10)),
      assistant({ type: "tool_use", id: "t2", name: "Bash", input: { command: "sleep 100" } }),
    ),
  );
  expect(messages).toHaveLength(1);
  const [write, bash] = messages[0].parts as ToolPart[];
  expect((write.input as { content: string }).content).toHaveLength(INPUT_STRING_MAX);
  expect(write.output).toHaveLength(OUTPUT_MAX);
  expect(write.truncated).toBe(true);
  expect(bash.state).toBe("input-available");
  expect(pendingTools(messages).map((p) => p.toolCallId)).toEqual(["t2"]);
});

test("pendingTools は、最後が assistant でなければ空", () => {
  expect(pendingTools(parseTranscript(jsonl(assistant({ type: "tool_use", id: "t1", name: "Bash", input: {} }), user("割り込み"))))).toEqual([]);
});

test("toolTitle は tool ごとの 1 行を返す", () => {
  expect(toolTitle("Bash", { command: "git status\ngit diff" })).toBe("git status");
  expect(toolTitle("Grep", { pattern: "foo", path: "/x" })).toBe("foo");
  expect(toolTitle("TodoWrite", { todos: [1, 2, 3] })).toBe("3 件");
  expect(toolTitle("mcp__s__add_repo", { owner: "o", repo: "r" })).toBe("o");
  expect(toolTitle("Unknown", null)).toBe("");
  expect(toolTitle("Bash", { command: "x".repeat(200) })).toHaveLength(121);
});

test("readTail は末尾だけを読み、途中から読んだときは欠けた先頭の行を捨てる", () => {
  const file = join(mkdtempSync(join(tmpdir(), "my-chat-")), "t.jsonl");
  const lines = [user("1 つ目"), user("2 つ目"), user("3 つ目")];
  writeFileSync(file, jsonl(...lines));
  const whole = readTail(file, 1_000_000);
  expect(whole.partial).toBe(false);
  expect(parseTranscript(whole.text)).toHaveLength(3);
  const tail = readTail(file, Buffer.byteLength(lines[2]) + 10);
  expect(tail.partial).toBe(true);
  expect(tail.size).toBe(whole.size);
  expect(parseTranscript(tail.text).map((m) => (m.parts[0] as { text: string }).text)).toEqual(["3 つ目"]);
});
