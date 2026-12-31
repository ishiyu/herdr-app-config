// my-chat の本体の入口（bin/my-chat が bun で起動する）。mod は exec でここを呼び、結果を stdout の JSON 1 つで受け取る。
//
//   my-chat snapshot <terminal> [--limit <件数>] [--bytes <バイト数>] [--if-changed <印>]
//       terminal の claude の会話を UIMessage の並びで返す。--if-changed に前回の stamp を渡すと、変わっていなければ本文を省く
//   my-chat send <terminal> <本文>     claude の入力欄へ本文を送る（hc send）。前面が claude でなければ送らない
//   my-chat keys <terminal> <キー>     claude へキーを送る（hc keys）。止める（escape）などに使う
//   my-chat open [<terminal>] [--tab]  Herdr の画面に my-chat を開く（既定は右に分割、--tab は新しいタブ）
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { claudeInFront, resolveSession, type HcTerminal } from "./session.ts";
import { parseTranscript, pendingTools, readTail } from "./transcript.ts";

// 読む記録の末尾の大きさと、返す UIMessage の数の既定。mod の「前を読む」で増やす
const DEFAULT_BYTES = 3_000_000;
const DEFAULT_LIMIT = 40;
// hc send は相手の入力欄に人の書きかけがあると待つので、長めに待つ
const SEND_TIMEOUT_MS = 90_000;
// mod から送ってよいキー（hc keys の名前）
const KEYS = new Set(["escape", "enter", "up", "down", "tab", "shift+tab", "1", "2", "3", "4", "y", "n"]);

const HC = process.env.MY_CHAT_HC || "hc";
const HERDR_APP = process.env.MY_CHAT_HERDR_APP || "herdr-app";

type Ran = { code: number; stdout: string; stderr: string };

function runCommand(command: string, args: string[], timeout = 15_000, env: NodeJS.ProcessEnv = process.env): Ran {
  const r = spawnSync(command, args, { encoding: "utf8", timeout, env, maxBuffer: 64 * 1024 * 1024 });
  if (r.error) return { code: 127, stdout: "", stderr: String(r.error.message) };
  return { code: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function reply(value: Record<string, unknown>): never {
  process.stdout.write(`${JSON.stringify(value)}\n`);
  process.exit(value.ok === false ? 1 : 0);
}

const fail = (error: string): never => reply({ ok: false, error });

function option(args: string[], name: string): string | null {
  const at = args.indexOf(name);
  if (at === -1) return null;
  const value = args[at + 1];
  if (value === undefined) fail(`${name} には値が要ります`);
  args.splice(at, 2);
  return value;
}

function flag(args: string[], name: string): boolean {
  const at = args.indexOf(name);
  if (at === -1) return false;
  args.splice(at, 1);
  return true;
}

function positiveInt(text: string | null, fallback: number, name: string): number {
  if (text === null) return fallback;
  const n = Number(text);
  if (!Number.isInteger(n) || n <= 0) fail(`${name} には正の整数を渡してください: ${text}`);
  return n;
}

// hc get の JSON。terminal が無ければ（hc get は 3 で終わる）gone、ほかの失敗は投げる
function hcGet(address: string): HcTerminal | "gone" {
  const got = runCommand(HC, ["get", address, "--json"]);
  if (got.code === 3) return "gone";
  if (got.code !== 0) fail(`hc get ${address} が失敗しました（exit ${got.code}）: ${got.stderr.trim().slice(0, 300)}`);
  try {
    return JSON.parse(got.stdout) as HcTerminal;
  } catch {
    return fail(`hc get ${address} の出力を JSON として読めません: ${got.stdout.slice(0, 200)}`);
  }
}

function terminalView(address: string, t: HcTerminal) {
  return {
    address,
    state: typeof t.state === "string" ? t.state : "",
    status: typeof t.status?.state === "string" ? t.status.state : "",
    name: typeof t.name === "string" ? t.name : "",
    cwd: typeof t.cwd === "string" ? t.cwd : "",
    claude: claudeInFront(t),
  };
}

function snapshot(args: string[]): never {
  const limit = positiveInt(option(args, "--limit"), DEFAULT_LIMIT, "--limit");
  const bytes = positiveInt(option(args, "--bytes"), DEFAULT_BYTES, "--bytes");
  const known = option(args, "--if-changed");
  const [address] = args;
  if (!address) fail("usage: my-chat snapshot <terminal> [--limit <件数>] [--bytes <バイト数>] [--if-changed <印>]");

  const t = hcGet(address);
  if (t === "gone") return reply({ ok: true, terminal: { address, state: "gone", status: "", name: "", cwd: "", claude: false }, session: null, messages: [], pending: [], older: false, stamp: "gone" });
  const terminal = terminalView(address, t);
  const session = resolveSession(t, process.env, homedir());
  if ("reason" in session) return reply({ ok: true, terminal, session: null, reason: session.reason, messages: [], pending: [], older: false, stamp: "none" });
  if (session.file === null) return reply({ ok: true, terminal, session, messages: [], pending: [], older: false, stamp: `${session.id}:empty` });

  let tail: ReturnType<typeof readTail>;
  try {
    tail = readTail(session.file, bytes);
  } catch (e) {
    return fail(`会話の記録を読めません（${session.file}）: ${(e as Error).message}`);
  }
  // 記録が同じなら、mod は前回の UIMessage をそのまま使える。terminal の状態は毎回返す
  const stamp = `${session.id}:${tail.size}:${tail.mtimeMs}:${limit}:${bytes}`;
  if (known === stamp) return reply({ ok: true, unchanged: true, terminal, stamp });

  const all = parseTranscript(tail.text);
  const messages = all.slice(-limit);
  return reply({
    ok: true,
    terminal,
    session,
    messages,
    pending: pendingTools(messages).map((p) => p.toolCallId),
    // 返した分より前に会話があるか
    older: tail.partial || all.length > messages.length,
    stamp,
  });
}

// 前面が claude の terminal か確かめる。違えば、本文をシェルに打たせないよう断る
function claudeTerminalOrFail(address: string): void {
  const t = hcGet(address);
  if (t === "gone") fail(`terminal ${address} はもうありません`);
  else if (!claudeInFront(t)) fail(`terminal ${address} の前面で claude が動いていないので送りません`);
}

function send(args: string[]): never {
  const [address, text] = args;
  if (!address || text === undefined || args.length !== 2) fail("usage: my-chat send <terminal> <本文>");
  if (text.trim() === "") fail("本文が空です");
  claudeTerminalOrFail(address);
  // hc send は送り手の HC_TERMINAL_ID があると本文を <hc from> で包むので外す
  const { HC_TERMINAL_ID: _, ...env } = process.env;
  const sent = runCommand(HC, ["send", address, text], SEND_TIMEOUT_MS, env);
  if (sent.code !== 0) fail(`hc send が失敗しました（exit ${sent.code}）: ${sent.stderr.trim().slice(0, 300)}`);
  return reply({ ok: true });
}

function keys(args: string[]): never {
  const [address, key] = args;
  if (!address || !key || args.length !== 2) fail("usage: my-chat keys <terminal> <キー>");
  if (!KEYS.has(key)) fail(`送れないキーです: ${key}（${[...KEYS].join(" ")}）`);
  claudeTerminalOrFail(address);
  const pressed = runCommand(HC, ["keys", address, key]);
  if (pressed.code !== 0) fail(`hc keys が失敗しました（exit ${pressed.code}）: ${pressed.stderr.trim().slice(0, 300)}`);
  return reply({ ok: true });
}

function open(args: string[]): never {
  const tab = flag(args, "--tab");
  // 番号を省くと、このコマンドを呼んだ terminal（hc が子に渡す HC_TERMINAL_ID）
  const address = args[0] ?? process.env.HC_TERMINAL_ID ?? "";
  if (args.length > 1) fail("usage: my-chat open [<terminal>] [--tab]");
  const props = JSON.stringify(address === "" ? {} : { terminal: address });
  const command = tab
    ? ["do", "tab.new", "--name", address === "" ? "chat" : `chat ${address}`, "--mod", "my-chat", "--props", props]
    : ["do", "pane.split", "--direction", "right", "--mod", "my-chat", "--props", props];
  const opened = runCommand(HERDR_APP, command);
  if (opened.code !== 0) fail(`herdr-app ${command.slice(0, 2).join(" ")} が失敗しました（exit ${opened.code}）: ${opened.stderr.trim().slice(0, 300)}`);
  return reply({ ok: true, terminal: address || null });
}

const [command, ...rest] = process.argv.slice(2);
switch (command) {
  case "snapshot":
    snapshot(rest);
  case "send":
    send(rest);
  case "keys":
    keys(rest);
  case "open":
    open(rest);
  default:
    fail("usage: my-chat snapshot|send|keys|open …");
}
