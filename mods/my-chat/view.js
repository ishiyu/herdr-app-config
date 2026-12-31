// 画面の部品が使う、描画に依らない計算（Herdr の API を呼ばないので bun test で確かめられる）

// Markdown の code fence で囲む。本文に ``` があっても閉じないよう、本文の中のいちばん長い ` の並びより長い fence にする
export function fence(text, lang = "") {
  const longest = Math.max(2, ...[...String(text).matchAll(/`+/g)].map((m) => m[0].length));
  const mark = "`".repeat(longest + 1);
  return `${mark}${lang}\n${text}\n${mark}`;
}

// assistant の本文を、描く単位（TextView 1 つ分）に分ける。縦に長い 1 つの TextView はスクロールでちらつくので、
// 空行で段落に切り、size 字を超えるまでは隣の段落とまとめる。code fence の中の空行では切らない
export function proseChunks(markdown, size = 1500) {
  const blocks = [];
  let block = [];
  let fenceMark = null;
  const flush = () => {
    if (block.length) blocks.push(block.join("\n"));
    block = [];
  };
  for (const line of String(markdown).split("\n")) {
    const m = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (fenceMark === null) {
      if (m) {
        // fence は前の段落から切り離す
        flush();
        fenceMark = m[1];
        block.push(line);
      } else if (line.trim() === "") flush();
      else block.push(line);
    } else {
      block.push(line);
      if (m && m[1][0] === fenceMark[0] && m[1].length >= fenceMark.length && line.trim() === m[1]) {
        fenceMark = null;
        flush();
      }
    }
  }
  flush();
  const chunks = [];
  for (const b of blocks) {
    const last = chunks.at(-1);
    if (last !== undefined && last.length + 2 + b.length <= size) chunks[chunks.length - 1] = `${last}\n\n${b}`;
    else chunks.push(b);
  }
  return chunks;
}

// tool の名前。MCP の tool（mcp__<server>__<tool>）は「server: tool」にする
export function toolLabel(name) {
  const m = String(name).match(/^mcp__(.+?)__(.+)$/);
  return m ? `${m[1]}: ${m[2]}` : String(name);
}

const diffLines = (text, sign) => String(text).split("\n").map((l) => `${sign} ${l}`);

// tool の入力を、カードの中に出す Markdown にする
export function toolInputMarkdown(part) {
  const i = part.input && typeof part.input === "object" ? part.input : {};
  const path = typeof i.file_path === "string" ? `\`${i.file_path}\`\n\n` : "";
  if (part.toolName === "Bash" && typeof i.command === "string") return fence(i.command, "bash");
  if (part.toolName === "Edit" && typeof i.old_string === "string") {
    return path + fence([...diffLines(i.old_string, "-"), ...diffLines(i.new_string ?? "", "+")].join("\n"), "diff");
  }
  if (part.toolName === "Write" && typeof i.content === "string") return path + fence(i.content);
  return fence(JSON.stringify(part.input ?? {}, null, 2), "json");
}

// reasoning の見出し。本文も時間も無い（記録に残らなかった）ものは出さないので null
export function reasoningLabel(part) {
  const seconds = typeof part.durationMs === "number" ? Math.round(part.durationMs / 1000) : 0;
  if (part.text.trim() === "" && seconds < 1) return null;
  return seconds >= 1 ? `Thought for ${seconds} second${seconds === 1 ? "" : "s"}` : "Thought";
}

export const userText = (message) => message.parts.filter((p) => p.type === "text").map((p) => p.text).join("\n\n");

// 送ったがまだ会話の記録に出ていない入力（{ text, at }）のうち、記録に出たものと古すぎるものを除く。
// claude が作業中に送った入力は、会話に入るまで記録に出ないので、その間は画面の末尾に仮の吹き出しで出す
export function stillPending(pending, messages, now, keepMs = 10 * 60 * 1000) {
  return pending.filter((p) => {
    if (now - p.at > keepMs) return false;
    const head = p.text.slice(0, 200);
    return !messages.some((m) => m.role === "user" && Date.parse(m.metadata?.at ?? "") >= p.at - 5000 && userText(m).includes(head));
  });
}

// 1 件の入力のうち、畳んで出す行（lines 行まで）。畳む必要が無ければ null
export function foldedLines(text, lines = 8) {
  const all = String(text).split("\n");
  return all.length > lines || text.length > lines * 160 ? all.slice(0, lines).join("\n").slice(0, lines * 160) : null;
}
