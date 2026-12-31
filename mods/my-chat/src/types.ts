// mod に渡す会話の形。AI SDK の UIMessage（id・role・parts）に寄せる。
// text / reasoning / dynamic-tool は AI SDK と同じ名前と state で、会話の外の知らせだけ data-notice にする

export type TextPart = { type: "text"; text: string };

// thinking の本文は claude が記録に残さないことがある（空文字）。そのときも掛かった時間だけは出せる
export type ReasoningPart = { type: "reasoning"; text: string; durationMs: number | null };

export type ToolPart = {
  type: "dynamic-tool";
  toolCallId: string;
  toolName: string;
  // カードの見出しに出す 1 行（コマンドの説明・ファイルのパスなど）。無ければ空
  title: string;
  state: "input-available" | "output-available" | "output-error";
  input: unknown;
  output: string | null;
  // 入力か出力を切り詰めたか
  truncated: boolean;
};

export type NoticeKind = "command" | "command-output" | "compact" | "interrupted" | "task" | "error";
export type NoticePart = { type: "data-notice"; data: { kind: NoticeKind; text: string } };

export type Part = TextPart | ReasoningPart | ToolPart | NoticePart;

export type UIMessage = {
  id: string;
  role: "user" | "assistant" | "system";
  parts: Part[];
  metadata: {
    at: string | null;
    model?: string;
    // user の入力の出どころ（human・peer など）。記録に無ければ付けない
    origin?: string;
    // claude が作業中に届き、後から会話に入った入力
    queued?: boolean;
    images?: number;
  };
};
