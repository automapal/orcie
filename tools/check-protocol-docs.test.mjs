// Tests for tools/check-protocol-docs.mjs (node --test tools/check-protocol-docs.test.mjs), byo-agents §9.8 test 3.
// [automapal-orcie-be-3]
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { HANDLER, PAGES, handlerRoutes, pageRoutes, protocolDocGaps, regexPaths } from "./check-protocol-docs.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (f) => readFileSync(join(root, f), "utf8");
const script = fileURLToPath(new URL("./check-protocol-docs.mjs", import.meta.url));

test("reads every path the /x/v1 handler matches, plus /link", () => {
  assert.deepEqual(handlerRoutes(read(HANDLER)), [
    "/ack", "/ask", "/bye", "/claim", "/claims", "/claims/:id", "/conversations", "/conversations/:id/messages", "/hello", "/inbox", "/link", "/me",
    "/progress", "/reply", "/todos", "/todos/:id", "/todos/:id/withdraw", "/todos/recipients", "/tools", "/tools/:id", "/vault", "/vault/get", "/working",
  ]);
  assert.deepEqual(regexPaths("^\\/a\\/([^/]+)\\/b$"), ["/a/:id/b"]);
  assert.deepEqual(regexPaths("^\\/t\\/(t_[a-z]{1,4})(\\/w)?$"), ["/t/:id", "/t/:id/w"]);
});

test("reads route headings, with several methods, parameters and a query", () => {
  assert.deepEqual(pageRoutes("## x\n### `GET, POST /x/v1/conversations/{id}/messages`\n#### `GET /x/v1/inbox?wait=25`\n`POST /x/v1/me` in text\n"), [
    { method: "GET", path: "/conversations/:id/messages" }, { method: "POST", path: "/conversations/:id/messages" },
    { method: "GET", path: "/inbox" },
  ]);
});

test("both protocol pages on this tree document every route and agree", () => {
  assert.deepEqual(protocolDocGaps(read(HANDLER), read(PAGES[0]), read(PAGES[1])), []);
  const r = spawnSync(process.execPath, [script], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
});

test("a new route without docs fails, and so do a page missing a route and pages that disagree", () => {
  const h = read(HANDLER), en = read(PAGES[0]), zh = read(PAGES[1]);
  const planted = h.replace('route === "/me")', 'route === "/me") return 1;\n    if (req.method === "POST" && route === "/teleport")');
  assert.deepEqual(protocolDocGaps(planted, en, zh), [
    "en: no heading for /x/v1/teleport (the handler matches it)", "zh-CN: no heading for /x/v1/teleport (the handler matches it)",
  ]);
  const noClaim = zh.replace(/^(#{2,4} [^\n]*)`POST \/x\/v1\/claim`/m, "$1`claim`");
  assert.notEqual(noClaim, zh, "the zh-CN page heads POST /x/v1/claim");
  assert.deepEqual(protocolDocGaps(h, en, noClaim), ["zh-CN: no heading for /x/v1/claim (the handler matches it)", "zh-CN: no heading for POST /claim (the English page has one)"]);
  const extra = `${en}\n### \`POST /x/v1/me\`\n`;
  assert.deepEqual(protocolDocGaps(h, extra, zh), ["zh-CN: no heading for POST /me (the English page has one)"]);
  const gone = `${en}\n### \`GET /x/v1/gone\`\n`;
  assert.ok(protocolDocGaps(h, gone, zh).includes("en: a heading for /x/v1/gone, which the handler does not match"));

  const dir = mkdtempSync(join(tmpdir(), "protocol-docs-"));
  try {
    const files = ["h.ts", "en.md", "zh.md"].map((f) => join(dir, f));
    [planted, en, zh].forEach((s, i) => writeFileSync(files[i], s));
    const r = spawnSync(process.execPath, [script, ...files], { encoding: "utf8" });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /no heading for \/x\/v1\/teleport/);
  } finally { rmSync(dir, { recursive: true }); }
});
