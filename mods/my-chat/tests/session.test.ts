import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeInFront, configDirs, projectDirName, resolveSession, sessionIdInArgv } from "../src/session.ts";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

// 偽の home。~/.claude と、作業フォルダ work を持つ
function home() {
  const root = mkdtempSync(join(tmpdir(), "my-chat-home-"));
  const work = join(root, "work");
  mkdirSync(join(root, ".claude", "projects", projectDirName(work)), { recursive: true });
  mkdirSync(join(root, ".claude", "sessions"), { recursive: true });
  mkdirSync(work, { recursive: true });
  return { root, work, claude: join(root, ".claude"), project: join(root, ".claude", "projects", projectDirName(work)) };
}

test("claudeInFront は、動いている terminal の前面のプログラムで見る", () => {
  expect(claudeInFront({ state: "live", foreground: { argv: ["/opt/bin/claude", "--model", "x"] } })).toBe(true);
  expect(claudeInFront({ state: "live", foreground: { name: "claude", argv: ["node", "cli.js"] } })).toBe(true);
  // 印（status）だけでは claude とみなさない。claude が終わってシェルが残った terminal にも残るため
  expect(claudeInFront({ state: "live", status: { app: "claude-code", state: "idle" }, foreground: { argv: ["zsh"] } })).toBe(false);
  expect(claudeInFront({ state: "exited", foreground: { argv: ["claude"] } })).toBe(false);
  expect(claudeInFront({ state: "live", foreground: null })).toBe(false);
});

test("sessionIdInArgv は起動の引数の会話の id を返す", () => {
  expect(sessionIdInArgv(["claude", "--model", "x", "--session-id", A, "最初の入力"])).toBe(A);
  expect(sessionIdInArgv(["claude", "--resume", B])).toBe(B);
  expect(sessionIdInArgv(["claude", `--resume=${B}`])).toBe(B);
  expect(sessionIdInArgv(["claude", "--resume"])).toBeNull();
  expect(sessionIdInArgv(["claude", "--session-id", "uuid ではない"])).toBeNull();
});

test("claude の登録（sessions/<pid>.json）の会話を、起動の引数より先に使う", () => {
  const h = home();
  writeFileSync(join(h.claude, "sessions", "42.json"), JSON.stringify({ pid: 42, sessionId: B, cwd: h.work }));
  writeFileSync(join(h.project, `${A}.jsonl`), "");
  writeFileSync(join(h.project, `${B}.jsonl`), "");
  const t = { state: "live", cwd: h.work, foreground: { pid: 42, argv: ["claude", "--session-id", A] } };
  expect(resolveSession(t, {}, h.root)).toEqual({ id: B, file: join(h.project, `${B}.jsonl`), configDir: h.claude, guessed: false });
});

test("登録が無ければ起動の引数の会話。記録が別の名前のフォルダにあっても会話の id で見つける", () => {
  const h = home();
  mkdirSync(join(h.claude, "projects", "-other"), { recursive: true });
  writeFileSync(join(h.claude, "projects", "-other", `${A}.jsonl`), "");
  const t = { state: "live", cwd: h.work, foreground: { pid: 7, argv: ["claude", "--resume", A] } };
  expect(resolveSession(t, {}, h.root)).toEqual({ id: A, file: join(h.claude, "projects", "-other", `${A}.jsonl`), configDir: h.claude, guessed: false });
  // まだ 1 度も入力していない会話は、記録のファイルが無い
  expect(resolveSession({ ...t, foreground: { argv: ["claude", "--session-id", B] } }, {}, h.root)).toEqual({ id: B, file: null, configDir: h.claude, guessed: false });
});

test("会話の id が分からなければ、作業フォルダのいちばん新しい記録で代える", () => {
  const h = home();
  writeFileSync(join(h.project, `${A}.jsonl`), "");
  writeFileSync(join(h.project, `${B}.jsonl`), "");
  utimesSync(join(h.project, `${A}.jsonl`), new Date(1_000_000), new Date(1_000_000));
  expect(resolveSession({ state: "live", cwd: h.work, foreground: { argv: ["claude"] } }, {}, h.root)).toEqual({ id: B, file: join(h.project, `${B}.jsonl`), configDir: h.claude, guessed: true });
});

test("local projects の project.json の設定フォルダを、~/.claude より先に探す", () => {
  const h = home();
  const account = join(h.root, "account");
  const thread = join(h.work, "threads", "t001");
  mkdirSync(join(account, "projects", projectDirName(thread)), { recursive: true });
  mkdirSync(thread, { recursive: true });
  writeFileSync(join(h.work, "project.json"), JSON.stringify({ claudeConfigDir: account }));
  writeFileSync(join(account, "projects", projectDirName(thread), `${A}.jsonl`), "");
  expect(configDirs(thread, { CLAUDE_CONFIG_DIR: "/無いフォルダ" }, h.root)).toEqual([account, h.claude]);
  const t = { state: "live", cwd: thread, foreground: { argv: ["claude", "--session-id", A] } };
  expect(resolveSession(t, {}, h.root)).toMatchObject({ id: A, configDir: account, guessed: false });
});

test("設定フォルダも記録も無ければ理由を返す", () => {
  const root = mkdtempSync(join(tmpdir(), "my-chat-empty-"));
  expect(resolveSession({ state: "live", cwd: "/x" }, {}, root)).toEqual({ reason: "claude の設定フォルダ（~/.claude）がありません" });
  const h = home();
  expect(resolveSession({ state: "live", cwd: h.work, foreground: { argv: ["claude"] } }, {}, h.root)).toEqual({ reason: "この terminal の claude の会話の記録が見つかりません" });
});
