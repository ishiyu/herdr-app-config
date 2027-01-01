import { test } from "node:test";
import assert from "node:assert/strict";
import { VIEWER_FILE, viewerModOf } from "../viewer.js";

test("viewerModOf: 最初の中身のある行の mod の名前を返し、無い・名前の形でないときは null", () => {
  assert.equal(VIEWER_FILE, ".config/local-projects/herdr-viewer.txt");
  assert.equal(viewerModOf("my-chat\n"), "my-chat");
  assert.equal(viewerModOf("# 画面を開く mod\n\n  my-chat  # 自作\nほかの行\n"), "my-chat");
  assert.equal(viewerModOf(null), null);
  assert.equal(viewerModOf(""), null);
  assert.equal(viewerModOf("# my-chat\n"), null);
  assert.equal(viewerModOf("my chat"), null);
  assert.equal(viewerModOf("../mods/x"), null);
});
