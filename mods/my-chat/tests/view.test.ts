import { expect, test } from "bun:test";
import { fence, foldedLines, proseChunks, reasoningLabel, stillPending, toolInputMarkdown, toolLabel } from "../view.js";

test("fence は、本文の中の ` の並びより長い fence で囲む", () => {
  expect(fence("ls", "bash")).toBe("```bash\nls\n```");
  expect(fence("a ``` b ```` c")).toBe("`````\na ``` b ```` c\n`````");
});

test("proseChunks は空行で切り、短い段落はまとめ、code fence の中では切らない", () => {
  expect(proseChunks("a\n\nb\n\nc")).toEqual(["a\n\nb\n\nc"]);
  expect(proseChunks("a\n\nb\n\nc", 3)).toEqual(["a", "b", "c"]);
  const code = "```js\nconst a = 1;\n\nconst b = 2;\n```";
  expect(proseChunks(`前\n${code}\n後`, 5)).toEqual(["前", code, "後"]);
  // 閉じていない fence（書いている途中の本文）は、最後まで 1 つにする
  expect(proseChunks("前\n\n```\na\n\nb", 1)).toEqual(["前", "```\na\n\nb"]);
  expect(proseChunks("")).toEqual([]);
});

test("toolInputMarkdown は tool ごとの見せ方にする", () => {
  expect(toolInputMarkdown({ toolName: "Bash", input: { command: "ls" } })).toBe("```bash\nls\n```");
  expect(toolInputMarkdown({ toolName: "Edit", input: { file_path: "/a.ts", old_string: "x\ny", new_string: "z" } })).toBe("`/a.ts`\n\n```diff\n- x\n- y\n+ z\n```");
  expect(toolInputMarkdown({ toolName: "Write", input: { file_path: "/a.md", content: "本文" } })).toBe("`/a.md`\n\n```\n本文\n```");
  expect(toolInputMarkdown({ toolName: "Grep", input: { pattern: "x" } })).toBe('```json\n{\n  "pattern": "x"\n}\n```');
  expect(toolInputMarkdown({ toolName: "X", input: null })).toBe("```json\n{}\n```");
});

test("toolLabel と reasoningLabel", () => {
  expect(toolLabel("mcp__claude-code-remote__add_repo")).toBe("claude-code-remote: add_repo");
  expect(toolLabel("Bash")).toBe("Bash");
  expect(reasoningLabel({ text: "", durationMs: 2400 })).toBe("Thought for 2 seconds");
  expect(reasoningLabel({ text: "", durationMs: 1000 })).toBe("Thought for 1 second");
  expect(reasoningLabel({ text: "考えた", durationMs: null })).toBe("Thought");
  expect(reasoningLabel({ text: "", durationMs: 120 })).toBeNull();
});

test("stillPending は、記録に出た入力と古すぎる入力を除く", () => {
  const at = Date.parse("2026-01-01T00:00:10.000Z");
  const message = (text: string, time: string) => ({ role: "user", parts: [{ type: "text", text }], metadata: { at: time } });
  const pending = [{ text: "届いた", at }, { text: "まだ", at }, { text: "古い", at: at - 11 * 60 * 1000 }];
  const messages = [message("届いた", "2026-01-01T00:00:12.000Z"), message("まだ", "2025-12-31T00:00:00.000Z")];
  // 同じ本文でも、送るより前の入力では消さない
  expect(stillPending(pending, messages, at + 1000)).toEqual([{ text: "まだ", at }]);
});

test("foldedLines は長い入力だけを畳む", () => {
  expect(foldedLines("短い")).toBeNull();
  expect(foldedLines(Array(20).fill("行").join("\n"))).toBe(Array(8).fill("行").join("\n"));
  expect(foldedLines("x".repeat(5000))).toHaveLength(1280);
});
