// D67, QA's vault_fill rules 1 and 2 in the sidecar's guard (packages/browser/src/fillguard.mjs). The real-Chromium half is the
// e2e spec d67-fill-guard.spec.ts.
import { describe, expect, it } from "vitest";
import { BLANK, blankDeep, blankText, createFillGuard, valueForms } from "../../browser/src/fillguard.mjs";

const page = (o: { loaders?: Record<string, string | undefined>; urls?: string[] } = {}) => ({
  loaderOf: async (t: string) => o.loaders?.[t],
  urls: async () => o.urls ?? [],
});

describe("D67 rule 2: a filled value never comes back to the agent", () => {
  const pw = `p@ss w&rd"<x>/é`;
  it("every form it takes: page text, URL and form body (either case), JSON, HTML", () => {
    const enc = encodeURIComponent(pw);
    for (const s of [pw, enc, enc.replace(/%20/g, "+"), enc.toLowerCase().replace(/%[0-9a-f]{2}/g, (m) => m.toLowerCase()), JSON.stringify(pw).slice(1, -1), "p@ss w&amp;rd&quot;&lt;x&gt;/é"]) {
      expect(blankText(`a=${s}&b=1`, [pw])).toBe(`a=${BLANK}&b=1`);
    }
    expect(valueForms("")).toEqual([]);
  });
  it("blanks inside a parsed MCP answer, keys included, and the line as a whole", () => {
    const g = createFillGuard();
    g.filled("t1", "L1", pw, "ann@example.com");
    const line = JSON.stringify({ jsonrpc: "2.0", id: 3, result: { content: [{ type: "text", text: `- textbox "Password": ${pw}\npost: p=${encodeURIComponent(pw)}` }], [pw]: 1 } });
    const out = g.outLine(line);
    expect(out).not.toContain("p@ss");
    expect(out).not.toContain(encodeURIComponent(pw));
    expect(out).toContain(BLANK);
    expect(blankDeep({ a: [pw] }, [pw])).toEqual({ a: [BLANK] });
    // Nothing held: lines go through unchanged.
    expect(createFillGuard().outLine(`{"x":"${"p"}"}`)).toBe(`{"x":"p"}`);
  });
  it("no page script while the filled document is still open in its tab; allowed once that tab moved on or closed", async () => {
    const g = createFillGuard();
    g.filled("t1", "L1", "S3cret-PW-123");
    expect(await g.before("browser_evaluate", {}, page({ loaders: { t1: "L1" } }))).toMatchObject({ allow: false });
    // ...in another tab too (a same-origin tab could reach it through window.opener)
    expect((await g.before("browser_evaluate", {}, page({ loaders: { t1: "L1", t2: "L9" } }))).allow).toBe(false);
    expect((await g.before("browser_evaluate", {}, page({ loaders: { t1: "L2" } }))).allow).toBe(true);
    g.filled("t1", "L2", "x".repeat(8));
    expect((await g.before("browser_evaluate", {}, page({ loaders: {} }))).allow).toBe(true); // the tab is gone
    // A failing check refuses rather than allows.
    g.filled("t1", "L3", "y".repeat(8));
    expect((await g.before("browser_evaluate", {}, { loaderOf: async () => { throw new Error("x"); }, urls: async () => [] })).allow).toBe(false);
  });
  it("nothing saved to a file while a value is held; other steps are untouched", async () => {
    const g = createFillGuard();
    expect((await g.before("browser_take_screenshot", { filename: "a.png" }, page())).allow).toBe(true);
    g.filled("t1", "L1", "S3cret-PW-123");
    for (const [n, a] of [["browser_take_screenshot", { filename: "a.png" }], ["browser_snapshot", { filename: "s.md" }], ["browser_network_requests", { filename: "n.txt" }]] as const) expect((await g.before(n, a, page())).allow).toBe(false);
    for (const n of ["browser_click", "browser_snapshot", "browser_network_request", "browser_navigate"]) expect((await g.before(n, {}, page({ loaders: { t1: "L1" } }))).allow).toBe(true);
  });
  it("a browser restart forgets the filled documents and values", async () => {
    const g = createFillGuard();
    g.filled("t1", "L1", "S3cret-PW-123");
    g.reset();
    expect(g.holding).toBe(false);
    expect(g.outLine(`{"t":"S3cret-PW-123"}`)).toContain("S3cret-PW-123");
    expect((await g.before("browser_evaluate", {}, page({ loaders: { t1: "L1" } }))).allow).toBe(true);
  });
});

describe("D67 rule 1: never fill a page of an origin the agent has scripted", () => {
  it("every open page's origin counts, before and after the script; kept across a restart and in the store", async () => {
    let saved: string[] = [];
    const g = createFillGuard({ load: () => [], save: (v) => { saved = v; } });
    expect(g.scripted("https://login.example")).toBe(false);
    await g.before("browser_evaluate", {}, page({ urls: ["https://login.example/a", "about:blank", "https://other.example/"] }));
    await g.after("browser_evaluate", page({ urls: ["https://login.example/a", "https://third.example/x"] }));
    expect(["https://login.example", "https://other.example", "https://third.example"].every((o) => g.scripted(o))).toBe(true);
    expect(g.scripted("http://login.example")).toBe(false); // another origin
    g.reset();
    expect(g.scripted("https://login.example")).toBe(true);
    expect(saved.sort()).toEqual(["https://login.example", "https://other.example", "https://third.example"]);
    // A new sidecar process reads them back.
    expect(createFillGuard({ load: () => saved, save: () => undefined }).scripted("https://third.example")).toBe(true);
    // Only page scripts count.
    const h = createFillGuard();
    await h.before("browser_click", {}, page({ urls: ["https://login.example/"] }));
    expect(h.scripted("https://login.example")).toBe(false);
    // A store that can't be read starts empty, not open-ended.
    expect(createFillGuard({ load: () => { throw new Error("x"); }, save: () => undefined }).scripted("https://x.example")).toBe(false);
  });
});
