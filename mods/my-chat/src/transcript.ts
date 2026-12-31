// claude の会話の記録（<設定フォルダ>/projects/<作業フォルダ由来の名前>/<会話の id>.jsonl）を、mod が描く UIMessage の並びにする。
// 記録は 1 行 1 JSON で、assistant の応答は content の block（text・thinking・tool_use）ごとに 1 行ずつ足される。
// 人の入力から次の人の入力までの assistant の行を 1 つの assistant の UIMessage にまとめ、tool の結果（user の行の tool_result）は
// 同じ id の tool の part に入れる
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import type { NoticeKind, Part, ToolPart, UIMessage } from "./types.ts";

// tool の出力と、tool の入力の中の文字列 1 つを、この字数で切る（mod の exec が受け取れる出力は 8 MiB まで）
export const OUTPUT_MAX = 8000;
export const INPUT_STRING_MAX = 4000;

// 会話に出す行の種類。ほかの種類（api-request-route・data-flow-records など。数 MB の行もある）は JSON として読まずに飛ばす
const CONVERSATION_TYPES = new Set(["user", "assistant", "system", "attachment"]);

type Line = Record<string, unknown>;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

function cut(text: string, max: number): { text: string; cut: boolean } {
  return text.length > max ? { text: text.slice(0, max), cut: true } : { text, cut: false };
}

// tool の入力の中の長い文字列を切る。切ったら flag.cut を立てる
function capInput(value: unknown, flag: { cut: boolean }, depth = 0): unknown {
  if (typeof value === "string") {
    const c = cut(value, INPUT_STRING_MAX);
    if (c.cut) flag.cut = true;
    return c.text;
  }
  if (depth > 6) return null;
  if (Array.isArray(value)) return value.map((v) => capInput(v, flag, depth + 1));
  if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, capInput(v, flag, depth + 1)]));
  return value;
}

const firstLine = (text: string): string => text.split("\n", 1)[0].trim();

// パスの最後の 2 階層（長いパスでも、どのファイルかが見出しで分かる長さにする）
function shortPath(path: string): string {
  const parts = path.split("/").filter(Boolean);
  return parts.length <= 2 ? path : `…/${parts.slice(-2).join("/")}`;
}

// tool のカードの見出しに出す 1 行
export function toolTitle(name: string, input: unknown): string {
  const i = isObject(input) ? input : {};
  const pick = (...keys: string[]): string => {
    for (const k of keys) if (typeof i[k] === "string" && i[k] !== "") return i[k] as string;
    return "";
  };
  let title: string;
  switch (name) {
    case "Bash":
      title = pick("description") || firstLine(pick("command"));
      break;
    case "Read":
    case "Edit":
    case "Write":
    case "NotebookEdit":
      title = shortPath(pick("file_path", "notebook_path"));
      break;
    case "Grep":
    case "Glob":
      title = pick("pattern");
      break;
    case "WebFetch":
      title = pick("url");
      break;
    case "WebSearch":
      title = pick("query");
      break;
    case "TodoWrite":
      title = Array.isArray(i.todos) ? `${i.todos.length} 件` : "";
      break;
    default:
      title = firstLine(pick("description", "title", "subject", "skill", "query", "prompt", "command", "path", "name") || (Object.values(i).find((v) => typeof v === "string" && v !== "") as string | undefined) || "");
  }
  return title.length > 120 ? `${title.slice(0, 120)}…` : title;
}

// tool の結果の content（文字列か、text・image の block の並び）を 1 つの文字列にする
function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return content == null ? "" : JSON.stringify(content);
  return content
    .map((b) => {
      if (!isObject(b)) return "";
      if (b.type === "text") return str(b.text);
      if (b.type === "image") return "[画像]";
      return `[${str(b.type) || "?"}]`;
    })
    .join("\n");
}

const tagBody = (text: string, tag: string): string | null => {
  const m = text.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
  return m ? m[1].trim() : null;
};

// user の行の文字列が、人の入力ではなく claude が記録に残した印なら、会話の外の知らせにする。
// 人の入力なら null。出さないものは "skip"
function noticeOf(text: string): { kind: NoticeKind; text: string } | "skip" | null {
  const head = text.trimStart();
  if (head.startsWith("<command-name>") || head.startsWith("<command-message>")) {
    const name = tagBody(text, "command-name") ?? "";
    const args = tagBody(text, "command-args") ?? "";
    return name === "" ? "skip" : { kind: "command", text: args === "" ? name : `${name} ${args}` };
  }
  if (head.startsWith("<local-command-stdout>") || head.startsWith("<local-command-stderr>")) {
    const body = tagBody(text, "local-command-stdout") ?? tagBody(text, "local-command-stderr") ?? "";
    return body === "" ? "skip" : { kind: "command-output", text: body };
  }
  if (head.startsWith("<local-command-caveat>") || head.startsWith("<system-reminder>")) return "skip";
  if (head.startsWith("<task-notification>")) return { kind: "task", text: tagBody(text, "summary") ?? "バックグラウンドの作業が終わりました" };
  if (head.startsWith("[Request interrupted by user")) return { kind: "interrupted", text: "中断しました" };
  return null;
}

// 記録の文字列（改行区切りの JSON）を UIMessage の並びにする。JSON として読めない行（書きかけの行・切り出しの先頭の欠けた行）は飛ばす
export function parseTranscript(text: string): UIMessage[] {
  const messages: UIMessage[] = [];
  const tools = new Map<string, ToolPart>();
  // いま足している assistant の UIMessage。人の入力か知らせが入ると閉じる
  let current: UIMessage | null = null;
  let serial = 0;

  const push = (message: UIMessage) => {
    messages.push(message);
    current = message.role === "assistant" ? message : null;
  };
  const notice = (line: Line, kind: NoticeKind, body: string) =>
    push({ id: str(line.uuid) || `n${++serial}`, role: "system", parts: [{ type: "data-notice", data: { kind, text: body } }], metadata: { at: str(line.timestamp) || null } });
  const assistantPart = (line: Line, part: Part) => {
    if (current === null) {
      const message = isObject(line.message) ? line.message : {};
      push({ id: str(line.uuid) || `a${++serial}`, role: "assistant", parts: [], metadata: { at: str(line.timestamp) || null, ...(str(message.model) ? { model: str(message.model) } : {}) } });
    }
    current!.parts.push(part);
  };
  const userMessage = (line: Line, body: string, extra: Partial<UIMessage["metadata"]> = {}) => {
    const origin = isObject(line.origin) ? str(line.origin.kind) : "";
    push({
      id: str(line.uuid) || `u${++serial}`,
      role: "user",
      parts: [{ type: "text", text: body }],
      metadata: { at: str(line.timestamp) || null, ...(origin ? { origin } : {}), ...extra },
    });
  };
  // 人の入力の文字列。印なら知らせにし、そうでなければ user の UIMessage にする
  const userText = (line: Line, body: string, extra: Partial<UIMessage["metadata"]> = {}) => {
    if (body.trim() === "") return;
    const n = noticeOf(body);
    if (n === "skip") return;
    if (n !== null) notice(line, n.kind, n.text);
    else userMessage(line, body, extra);
  };

  for (const raw of text.split("\n")) {
    if (raw === "") continue;
    // 会話の行は {"parentUuid" で始まる。{"type":"<種類>" で始まる行は、会話に出す種類のときだけ読む
    const lead = raw.startsWith('{"type":"') ? raw.slice(9, raw.indexOf('"', 9)) : null;
    if (lead !== null && !CONVERSATION_TYPES.has(lead)) continue;
    let line: Line;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!isObject(parsed)) continue;
      line = parsed;
    } catch {
      continue;
    }
    // subagent の会話（sidechain）は本体の会話に混ぜない
    if (line.isSidechain === true) continue;
    const message = isObject(line.message) ? line.message : {};

    if (line.type === "assistant") {
      if (line.isApiErrorMessage === true) {
        notice(line, "error", resultText(message.content));
        continue;
      }
      for (const block of Array.isArray(message.content) ? message.content : []) {
        if (!isObject(block)) continue;
        if (block.type === "text") {
          if (str(block.text).trim() !== "") assistantPart(line, { type: "text", text: str(block.text) });
        } else if (block.type === "thinking" || block.type === "redacted_thinking") {
          const ms = typeof line.thinkingDurationMs === "number" ? line.thinkingDurationMs : null;
          assistantPart(line, { type: "reasoning", text: str(block.thinking), durationMs: ms });
        } else if (block.type === "tool_use") {
          const flag = { cut: false };
          const part: ToolPart = {
            type: "dynamic-tool",
            toolCallId: str(block.id),
            toolName: str(block.name),
            title: toolTitle(str(block.name), block.input),
            state: "input-available",
            input: capInput(block.input, flag),
            output: null,
            truncated: flag.cut,
          };
          tools.set(part.toolCallId, part);
          assistantPart(line, part);
        }
      }
    } else if (line.type === "user") {
      if (line.isCompactSummary === true) {
        notice(line, "compact", "ここまでの会話を要約しました");
        continue;
      }
      if (typeof message.content === "string") {
        if (line.isMeta !== true) userText(line, message.content);
        continue;
      }
      const texts: string[] = [];
      let images = 0;
      for (const block of Array.isArray(message.content) ? message.content : []) {
        if (!isObject(block)) continue;
        if (block.type === "tool_result") {
          // 切り出しの先頭より前で呼ばれた tool の結果は、入れる先が無いので捨てる
          const part = tools.get(str(block.tool_use_id));
          if (!part) continue;
          const c = cut(resultText(block.content), OUTPUT_MAX);
          part.state = block.is_error === true ? "output-error" : "output-available";
          part.output = c.text;
          if (c.cut) part.truncated = true;
        } else if (block.type === "text") {
          if (!str(block.text).trimStart().startsWith("<system-reminder>")) texts.push(str(block.text));
        } else if (block.type === "image") {
          images++;
        }
      }
      if (line.isMeta === true) continue;
      if (texts.length === 1 && images === 0) userText(line, texts[0]);
      else if (texts.length > 0 || images > 0) userMessage(line, texts.join("\n\n"), images > 0 ? { images } : {});
    } else if (line.type === "attachment") {
      // claude が作業中に届いた入力は、会話に入るときに queued_command の行になる
      const a = isObject(line.attachment) ? line.attachment : {};
      if (a.type !== "queued_command") continue;
      const origin = isObject(a.origin) ? str(a.origin.kind) : "";
      userText({ ...line, origin: origin ? { kind: origin } : undefined }, resultText(a.prompt), { queued: true });
    } else if (line.type === "system") {
      if (line.subtype === "compact_boundary") notice(line, "compact", "ここで会話を要約しました");
      else if (line.subtype === "api_error") notice(line, "error", str(line.content) || "API のエラー");
    }
  }
  return messages;
}

// 記録の末尾の maxBytes だけを読む。途中から読んだときは、先頭の欠けた行を捨てる。
// size はファイル全体の大きさ、partial は途中から読んだか
export function readTail(path: string, maxBytes: number): { text: string; size: number; mtimeMs: number; partial: boolean } {
  const fd = openSync(path, "r");
  try {
    const stat = fstatSync(fd);
    const start = Math.max(0, stat.size - maxBytes);
    const buffer = Buffer.alloc(stat.size - start);
    let read = 0;
    while (read < buffer.length) {
      const n = readSync(fd, buffer, read, buffer.length - read, start + read);
      if (n === 0) break;
      read += n;
    }
    let from = 0;
    if (start > 0) {
      const newline = buffer.indexOf(0x0a);
      from = newline === -1 ? read : newline + 1;
    }
    return { text: buffer.toString("utf8", from, read), size: stat.size, mtimeMs: stat.mtimeMs, partial: start > 0 };
  } finally {
    closeSync(fd);
  }
}

// 最後の assistant の UIMessage で、まだ結果の無い tool（実行中か、許可待ちで止まっている tool）
export function pendingTools(messages: UIMessage[]): ToolPart[] {
  const last = messages.at(-1);
  if (!last || last.role !== "assistant") return [];
  return last.parts.filter((p): p is ToolPart => p.type === "dynamic-tool" && p.state === "input-available");
}
