// #1717 [automapal-orcie-be]: the capabilities generator. Run: node --test tools/gen-capabilities.test.mjs (local-ci runs it).
import { strict as assert } from "node:assert";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { MAX_CHARS, OUT, ROOT, capabilitiesSection, renderModule } from "./gen-capabilities.mjs";

const guide = (docs) => {
  const d = mkdtempSync(join(tmpdir(), "orcie-caps-"));
  for (const [f, body] of Object.entries(docs)) writeFileSync(join(d, f), body);
  return d;
};

test("the committed file is what the docs give: one line per English guide doc, then one per design doc that has a line", () => {
  assert.equal(readFileSync(OUT, "utf8"), renderModule(capabilitiesSection()));
  const english = readdirSync(join(ROOT, "docs/guide")).filter((f) => f.endsWith(".md") && !f.includes(".zh-CN."));
  // #1717 gap 7 [automapal-orcie-fe-2]: design docs are listed only when they carry the line.
  const design = readdirSync(join(ROOT, "docs/design")).filter((f) => f.endsWith(".md") && !f.includes(".zh-CN.")
    && /^<!-- hr-capability: /m.test(readFileSync(join(ROOT, "docs/design", f), "utf8")));
  const text = capabilitiesSection();
  for (const f of english) assert.match(text, new RegExp(`\\(docs/guide/${f.replace(".", "\\.")}\\)$`, "m"), f);
  for (const f of design) assert.match(text, new RegExp(`\\(docs/design/${f.replace(".", "\\.")}\\)$`, "m"), f);
  assert.ok(design.includes("d1632-signin-plugins.md") && design.includes("d1660-sessions.md"));
  assert.equal(text.split("\n").length, english.length + design.length + 1);
  assert.ok(text.length <= MAX_CHARS);
});

test("a guide doc without an hr-capability line fails, naming the doc; translations are skipped", () => {
  const d = guide({
    "a.md": "# A\n\n<!-- hr-capability: Does A; Settings → A -->\n",
    "a.zh-CN.md": "# A (no line needed)\n",
    "b.md": "# B\n\nno line here\n",
    "c.md": "# C\n\n<!-- hr-capability: missing the how part -->\n",
  });
  try {
    assert.throws(() => capabilitiesSection(d), /b\.md, c\.md/);
    rmSync(join(d, "b.md")); rmSync(join(d, "c.md"));
    assert.match(capabilitiesSection(d), /^- Does A\. Turn on: Settings → A\. \(docs\/guide\/a\.md\)$/m);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("a section over the budget fails", () => {
  const docs = {};
  for (let i = 0; i < 40; i++) docs[`d${i}.md`] = `<!-- hr-capability: ${"x".repeat(100)}; Settings -->\n`;
  const d = guide(docs);
  try { assert.throws(() => capabilitiesSection(d), /over 4500/); } finally { rmSync(d, { recursive: true, force: true }); }
});

test("#1717 gap 7 [automapal-orcie-fe-2]: a design doc's line is optional, comes after the guide docs, and fails when malformed", () => {
  const g = guide({ "a.md": "<!-- hr-capability: Does A; Settings → A -->\n" });
  const d = guide({ "x.md": "# X, no line\n", "y.md": "<!-- hr-capability: Does Y; Settings → Y -->\n", "y.zh-CN.md": "<!-- hr-capability: bad -->\n" });
  try {
    assert.deepEqual(capabilitiesSection(g, d).split("\n").slice(1),
      ["- Does A. Turn on: Settings → A. (docs/guide/a.md)", "- Does Y. Turn on: Settings → Y. (docs/design/y.md)"]);
    writeFileSync(join(d, "z.md"), "<!-- hr-capability: no how part -->\n");
    assert.throws(() => capabilitiesSection(g, d), /: z\.md$/);
  } finally { for (const x of [g, d]) rmSync(x, { recursive: true, force: true }); }
});
