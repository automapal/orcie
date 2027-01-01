// #669 audit [automapal-orcie-fe-2]: source checks for the expanded browser's takeover column. The layout itself is checked
// in a real browser by packages/e2e/tests/d669-audit-ui.spec.ts (1440 and 390) and browser-column-ui.spec.ts (1280/1024/390).
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(__dirname, "../../../..");
const css = readFileSync(join(root, "apps/web/src/styles.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const panel = readFileSync(join(root, "apps/web/src/browser/BrowserPanel.tsx"), "utf8");
const spec = readFileSync(join(root, "packages/e2e/tests/d669-audit-ui.spec.ts"), "utf8");

// The body of the first `@media (min-width: 900px)` block that holds the column rules.
function wideBlock(): string {
  const re = /@media\s*\(min-width:\s*900px\)\s*\{/g;
  for (let m = re.exec(css); m; m = re.exec(css)) {
    let depth = 1, i = m.index + m[0].length;
    for (; i < css.length && depth > 0; i++) depth += css[i] === "{" ? 1 : css[i] === "}" ? -1 : 0;
    const body = css.slice(m.index + m[0].length, i - 1);
    if (body.includes(".bp-body")) return body;
  }
  return "";
}
const rule = (src: string, sel: string) => new RegExp(`${sel.replace(/[.]/g, "\\.")}\\s*\\{([^}]*)\\}`).exec(src)?.[1] ?? "";

describe("#669 the expanded browser puts its controls in a right column on wide screens", () => {
  it("(a)(b) at 900px and up the expanded body is a grid: the picture fills the rest, the column is 320px", () => {
    const wide = wideBlock();
    const body = rule(wide, ".browser-panel.max .bp-body");
    expect(body).toMatch(/display:\s*grid/);
    expect(body).toMatch(/grid-template-columns:\s*minmax\(0,\s*1fr\)\s+320px/);
    expect(body).toMatch(/flex:\s*1\s+1\s+auto/);
    expect(body).toMatch(/min-height:\s*0/);
    expect(rule(css, ".browser-panel.max .bp-screen")).toMatch(/aspect-ratio:\s*auto/);
    expect(rule(css, ".browser-panel.max")).toMatch(/position:\s*fixed/);
  });

  it("(d) outside that rule the wrappers add no box, so 390 keeps its stacked layout", () => {
    expect(rule(css, ".bp-body, .bp-main, .bp-side")).toMatch(/display:\s*contents/);
    expect(wideBlock()).not.toBe("");
    expect(wideBlock()).toContain(".browser-panel.max .bp-body"); // only the expanded view changes, not the floating one
  });

  it("(b) the column holds the type field, the note, Hand back and Downloads, after the picture", () => {
    const main = panel.indexOf('className="bp-main"');
    const side = panel.indexOf('data-testid="browser-side"');
    expect(main).toBeGreaterThan(-1);
    expect(side).toBeGreaterThan(main);
    const after = panel.slice(side);
    for (const id of ["browser-type-text", "browser-type-send", "browser-release-note", "browser-release", "<DownloadsSection"]) expect(after, id).toContain(id);
    expect(panel.slice(main, side)).toContain('className="bp-screen"');
  });

  it("(c) the resize handle stays for the floating view on wide screens", () => {
    expect(panel).toMatch(/const resizer = expanded \|\| !wide \? null/);
    expect(panel).toContain('data-testid="browser-resize"');
  });

  it("(e) the e2e audit has a test and a screenshot for each box", () => {
    for (const s of ["(a)(b)(e) 1440", "(c) 1440", "(d)(e) 390", "d669-expanded-1440.png", "d669-resized-1440.png", "d669-expanded-390.png", "toBe(320)", '"contents"']) expect(spec, s).toContain(s);
  });
});
