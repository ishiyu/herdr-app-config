// bin/my-chat を、偽の hc・herdr-app と偽の home で動かす
import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { projectDirName } from "../src/session.ts";

const BIN = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "my-chat");
const SESSION = "11111111-1111-4111-8111-111111111111";

// 偽の home と、呼ばれた引数を log に書く偽の hc・herdr-app。hc get は terminals のうち番号の合うものを返し、無ければ 3 で終わる
function setup(terminals: Record<string, unknown>) {
  const root = mkdtempSync(join(tmpdir(), "my-chat-cli-"));
  const work = join(root, "work");
  const project = join(root, ".claude", "projects", projectDirName(work));
  mkdirSync(project, { recursive: true });
  mkdirSync(work);
  const log = join(root, "calls.log");
  for (const [address, t] of Object.entries(terminals)) writeFileSync(join(root, `${address}.json`), JSON.stringify(t));
  const script = (name: string, body: string) => {
    writeFileSync(join(root, name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(join(root, name), 0o755);
    return join(root, name);
  };
  const hc = script("hc", `if [ "$1" = get ]; then [ -f "${root}/$2.json" ] || exit 3; cat "${root}/$2.json"; exit 0; fi\nprintf '%s|' "HC_TERMINAL_ID=\${HC_TERMINAL_ID:-}" "$@" >> "${log}"; echo >> "${log}"`);
  const app = script("herdr-app", `printf '%s|' "$@" >> "${log}"; echo >> "${log}"`);
  const run = (...args: string[]) => {
    const r = Bun.spawnSync([BIN, ...args], { env: { ...process.env, HOME: root, MY_CHAT_HC: hc, MY_CHAT_HERDR_APP: app, HC_TERMINAL_ID: "t9", CLAUDE_CONFIG_DIR: "" } });
    return { code: r.exitCode, out: JSON.parse(r.stdout.toString()) };
  };
  return { root, work, project, run, calls: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []) };
}

const claude = (cwd: string) => ({ address: "t1", state: "live", name: "thread", cwd, status: { app: "claude-code", state: "working" }, foreground: { pid: 1, name: "claude", argv: ["claude", "--session-id", SESSION] } });
const line = (type: string, content: unknown) => JSON.stringify({ parentUuid: null, uuid: crypto.randomUUID(), timestamp: "2026-01-01T00:00:00.000Z", type, message: { role: type, content } });

test("snapshot は terminal の状態と会話を返し、--if-changed が同じなら本文を省く", () => {
  const s = setup({});
  writeFileSync(join(s.root, "t1.json"), JSON.stringify(claude(s.work)));
  writeFileSync(
    join(s.project, `${SESSION}.jsonl`),
    [line("user", "1 つ目"), line("assistant", [{ type: "text", text: "はい" }]), line("user", "2 つ目"), line("assistant", [{ type: "tool_use", id: "x", name: "Bash", input: { command: "ls" } }])].join("\n") + "\n",
  );
  const first = s.run("snapshot", "t1", "--limit", "2");
  expect(first.code).toBe(0);
  expect(first.out.terminal).toEqual({ address: "t1", state: "live", status: "working", name: "thread", cwd: s.work, claude: true });
  expect(first.out.session).toMatchObject({ id: SESSION, guessed: false });
  expect(first.out.messages.map((m: { role: string }) => m.role)).toEqual(["user", "assistant"]);
  expect(first.out.pending).toEqual(["x"]);
  expect(first.out.older).toBe(true);

  const again = s.run("snapshot", "t1", "--limit", "2", "--if-changed", first.out.stamp);
  expect(again.out).toEqual({ ok: true, unchanged: true, terminal: first.out.terminal, stamp: first.out.stamp });
  // 読む数を変えたら、記録が同じでも本文を返す
  expect(s.run("snapshot", "t1", "--limit", "9", "--if-changed", first.out.stamp).out.messages).toHaveLength(4);
});

test("snapshot は、無くなった terminal と、会話の見つからない terminal を失敗にしない", () => {
  const s = setup({ t2: { state: "live", cwd: "/どこか", foreground: { argv: ["zsh"] } } });
  expect(s.run("snapshot", "t1").out).toMatchObject({ ok: true, terminal: { state: "gone" }, messages: [] });
  expect(s.run("snapshot", "t2").out).toMatchObject({ ok: true, terminal: { claude: false }, session: null, reason: "この terminal の claude の会話の記録が見つかりません" });
});

test("send は前面が claude のときだけ、HC_TERMINAL_ID を外して hc send を呼ぶ", () => {
  const s = setup({ t2: { state: "live", foreground: { argv: ["zsh"] } } });
  writeFileSync(join(s.root, "t1.json"), JSON.stringify(claude(s.work)));
  expect(s.run("send", "t1", "こんにちは\n2 行目 $HOME `x`").out).toEqual({ ok: true });
  expect(s.calls()).toEqual(["HC_TERMINAL_ID=|send|t1|こんにちは", "2 行目 $HOME `x`|"]);

  const shell = s.run("send", "t2", "rm -rf /");
  expect(shell.code).toBe(1);
  expect(shell.out).toEqual({ ok: false, error: "terminal t2 の前面で claude が動いていないので送りません" });
  expect(s.run("send", "t3", "x").out.error).toBe("terminal t3 はもうありません");
  expect(s.run("send", "t1", "  ").out.error).toBe("本文が空です");
  expect(s.calls()).toHaveLength(2);
});

test("keys は決めたキーだけを送る", () => {
  const s = setup({});
  writeFileSync(join(s.root, "t1.json"), JSON.stringify(claude(s.work)));
  expect(s.run("keys", "t1", "escape").out).toEqual({ ok: true });
  expect(s.run("keys", "t1", "ctrl+c").out.ok).toBe(false);
  expect(s.calls()).toEqual(["HC_TERMINAL_ID=t9|keys|t1|escape|"]);
});

test("open は右の分割か新しいタブに、terminal を props で渡して開く", () => {
  const s = setup({});
  expect(s.run("open", "t1").out).toEqual({ ok: true, terminal: "t1" });
  // 番号を省くと、呼んだ terminal（HC_TERMINAL_ID）
  expect(s.run("open", "--tab").out).toEqual({ ok: true, terminal: "t9" });
  expect(s.calls()).toEqual([
    'do|pane.split|--direction|right|--mod|my-chat|--props|{"terminal":"t1"}|',
    'do|tab.new|--name|chat t9|--mod|my-chat|--props|{"terminal":"t9"}|',
  ]);
});

test("知らないコマンドは使い方を返す", () => {
  const r = setup({}).run("nope");
  expect(r.code).toBe(1);
  expect(r.out.error).toStartWith("usage:");
});
