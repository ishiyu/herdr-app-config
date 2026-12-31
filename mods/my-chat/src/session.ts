// hc の terminal（hc get <番号> --json の出力）から、そこで動いている claude の会話の記録のファイルを探す
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

export type HcTerminal = {
  address?: unknown;
  state?: unknown;
  cwd?: unknown;
  name?: unknown;
  status?: { app?: unknown; state?: unknown } | null;
  foreground?: { pid?: unknown; name?: unknown; argv?: unknown; cwd?: unknown } | null;
};

export type Session = {
  // 会話の id。argv にも claude の登録にも無く、作業フォルダのいちばん新しい記録で代えたときは guessed が true
  id: string;
  // 記録のファイル。まだ 1 度も入力していない会話では無い（null）
  file: string | null;
  configDir: string;
  guessed: boolean;
};

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const lastName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const argvOf = (t: HcTerminal): string[] => (Array.isArray(t.foreground?.argv) ? t.foreground.argv.filter((a): a is string => typeof a === "string") : []);

// terminal の前面で claude が動いているか。hc send は相手がシェルだと本文をコマンドとして実行させてしまうので、
// 送る前にこれで確かめる。status の印は claude が終わってシェルが残った terminal にも残るので、前面のプログラムで見る
export function claudeInFront(t: HcTerminal): boolean {
  if (t.state !== "live") return false;
  const argv = argvOf(t);
  return lastName(argv[0] ?? "") === "claude" || str(t.foreground?.name) === "claude";
}

// claude の起動の引数にある会話の id（--session-id <id>・--resume <id>・-r <id> と、= でつないだ形）
export function sessionIdInArgv(argv: string[]): string | null {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if ((a === "--session-id" || a === "--resume" || a === "-r") && UUID.test(argv[i + 1] ?? "")) return argv[i + 1];
    const m = a.match(/^--(?:session-id|resume)=(.+)$/);
    if (m && UUID.test(m[1])) return m[1];
  }
  return null;
}

// 作業フォルダとその上のフォルダの project.json（local projects の project）が持つ claude の設定フォルダ。無ければ null。
// thread の作業フォルダは <project>/threads/<id>/ なので、上へ 4 階層まで見る
export function localProjectConfigDir(cwd: string): string | null {
  let dir = cwd;
  for (let i = 0; i < 5 && dir !== "" && dir !== "/"; i++) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(join(dir, "project.json"), "utf8"));
      const value = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>).claudeConfigDir : undefined;
      if (typeof value === "string" && value !== "") return value;
    } catch {
      // project.json が無い・読めないフォルダは飛ばす
    }
    dir = dirname(dir);
  }
  return null;
}

// 記録を探す claude の設定フォルダの候補（あるものだけ、重複なし）。local projects の project の設定フォルダ、
// 環境変数 CLAUDE_CONFIG_DIR、MY_CHAT_CLAUDE_CONFIG_DIRS（: 区切り）、~/.claude の順
export function configDirs(cwd: string, env: Record<string, string | undefined>, home: string): string[] {
  const dirs = [localProjectConfigDir(cwd), env.CLAUDE_CONFIG_DIR, ...(env.MY_CHAT_CLAUDE_CONFIG_DIRS ?? "").split(":"), join(home, ".claude")];
  return [...new Set(dirs.filter((d): d is string => typeof d === "string" && d !== "" && existsSync(d)))];
}

// claude が作業フォルダから作る、記録のフォルダの名前（英数字のほかを - にする）
export const projectDirName = (cwd: string): string => cwd.replace(/[^a-zA-Z0-9]/g, "-");

// 動いている claude が自分で書く登録（<設定フォルダ>/sessions/<pid>.json）の会話の id。/clear や /resume で会話が替わっても追える
function registeredSession(configDir: string, pid: number): string | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(configDir, "sessions", `${pid}.json`), "utf8"));
    const r = parsed as { pid?: unknown; sessionId?: unknown } | null;
    return r?.pid === pid && typeof r.sessionId === "string" && UUID.test(r.sessionId) ? r.sessionId : null;
  } catch {
    return null;
  }
}

// 会話の id の記録のファイル。作業フォルダから作った名前のフォルダを先に見て、無ければ全フォルダから会話の id で探す
function transcriptFile(configDir: string, cwd: string, id: string): string | null {
  const root = join(configDir, "projects");
  const direct = join(root, projectDirName(cwd), `${id}.jsonl`);
  if (existsSync(direct)) return direct;
  let names: string[];
  try {
    names = readdirSync(root).sort();
  } catch {
    return null;
  }
  for (const name of names) {
    const file = join(root, name, `${id}.jsonl`);
    if (existsSync(file)) return file;
  }
  return null;
}

// 作業フォルダのいちばん新しい記録
function newestTranscript(configDir: string, cwd: string): string | null {
  const dir = join(configDir, "projects", projectDirName(cwd));
  let best: { file: string; at: number } | null = null;
  try {
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".jsonl")) continue;
      const at = statSync(join(dir, name)).mtimeMs;
      if (best === null || at > best.at) best = { file: join(dir, name), at };
    }
  } catch {
    return null;
  }
  return best?.file ?? null;
}

// terminal で動いている claude の会話。見つからなければ理由
export function resolveSession(t: HcTerminal, env: Record<string, string | undefined>, home: string): Session | { reason: string } {
  const cwd = str(t.foreground?.cwd) || str(t.cwd);
  const dirs = configDirs(cwd, env, home);
  if (dirs.length === 0) return { reason: "claude の設定フォルダ（~/.claude）がありません" };
  const pid = typeof t.foreground?.pid === "number" ? t.foreground.pid : null;
  const fromArgv = sessionIdInArgv(argvOf(t));

  for (const configDir of dirs) {
    const id = (pid !== null ? registeredSession(configDir, pid) : null) ?? null;
    if (id !== null) return { id, file: transcriptFile(configDir, cwd, id), configDir, guessed: false };
  }
  if (fromArgv !== null) {
    for (const configDir of dirs) {
      const file = transcriptFile(configDir, cwd, fromArgv);
      if (file !== null) return { id: fromArgv, file, configDir, guessed: false };
    }
    return { id: fromArgv, file: null, configDir: dirs[0], guessed: false };
  }
  if (cwd !== "") {
    for (const configDir of dirs) {
      const file = newestTranscript(configDir, cwd);
      if (file !== null) return { id: lastName(file).replace(/\.jsonl$/, ""), file, configDir, guessed: true };
    }
  }
  return { reason: "この terminal の claude の会話の記録が見つかりません" };
}
