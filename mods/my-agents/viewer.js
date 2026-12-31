// claude の子の行を押したときに画面を開く mod の選び方。local projects の一覧の mod と同じファイルを、同じ読み方で読む
// （local-projects の core/src/state.js の VIEWER_FILE・viewerModOf）。一覧の行と sidebar の行で、開く画面をそろえるため

// user が mod の名前を 1 行で書くファイル（home からのパス）。例: my-chat
export const VIEWER_FILE = ".config/local-projects/herdr-viewer.txt";

// VIEWER_FILE の中身から mod の名前を返す。`#` から後ろと空行は読まず、最初の 1 行を使う。
// ファイルが無い（null）・中身が無い・mod の名前の形でないときは null（terminal.peek で画面を重ねて開く）
export function viewerModOf(text) {
  for (const raw of (text ?? "").split("\n")) {
    const line = raw.replace(/#.*$/, "").trim();
    if (line !== "") return /^[a-z0-9][a-z0-9-]*$/.test(line) ? line : null;
  }
  return null;
}
