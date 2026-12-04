import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const src = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
test("replyThread is declared in the same function that uses it", () => {
  const parts = src.split(/^(?:async )?function /m).slice(1); 
  const using = parts.filter((p) => /\breplyThread\b/.test(p.replace(/\blet replyThread\b/g, "")));
  assert.ok(using.length >= 1, "replyThread is used somewhere");
  for (const p of using) assert.match(p, /\blet replyThread\b/, `function ${p.slice(0, 40)} uses replyThread without declaring it`);
  for (const p of parts.filter((x) => /\blet replyThread\b/.test(x))) assert.ok(/\breplyThread\b/.test(p.replace(/\blet replyThread\b/, "")), `function ${p.slice(0, 40)} declares replyThread but never uses it`);
});
