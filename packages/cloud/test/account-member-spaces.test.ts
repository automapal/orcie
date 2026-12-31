// #3242/#3243 [automapal-orcie-fe-3]: the /account page script lists owned spaces first, then member spaces with a Member
// label, an Open link and connected state only (no release, unlink, version, last seen or linked). A row with no role is an
// owner row, so the page works before GET /api/account/instances sends role. The script runs in node:vm over a small DOM
// stand-in with GET /api/account/instances answered by the test.
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { ACCOUNT_SCRIPT } from "../src/account-page.js";
import { ACCOUNT_MESSAGES } from "../src/i18n.js";

class Node {
  readonly children: Node[] = [];
  readonly attrs: Record<string, string> = {};
  className = ""; hidden = false; disabled = false; href = ""; rel = ""; type = ""; tabIndex = 0;
  onclick: (() => unknown) | null = null;
  private own = "";
  constructor(readonly tag: string) {}
  get textContent(): string { return this.own + this.children.map((c) => c.textContent).join(""); }
  set textContent(v: string) { this.own = String(v); this.children.length = 0; }
  append(...xs: (Node | string)[]): void {
    for (const x of xs) { if (typeof x === "string") { const t = new Node("#text"); t.textContent = x; this.children.push(t); } else this.children.push(x); }
  }
  setAttribute(k: string, v: string): void { this.attrs[k] = v; }
  focus(): void {}
  all(): Node[] { return this.children.flatMap((c) => [c, ...c.all()]); }
  querySelectorAll(tag: string): Node[] { return this.all().filter((n) => n.tag === tag); }
}

async function render(instances: readonly Record<string, unknown>[], lang = "en"): Promise<Node[]> {
  const byId: Record<string, Node> = { list: new Node("ul"), s: new Node("p"), who: new Node("p"), out: new Node("button"), t: new Node("h1") };
  const fetch = async (path: string) => {
    expect(path).toBe("/api/account/instances");
    return { status: 200, json: async () => ({ csrf: "c", account: { email: "a@example.com" }, instances }) };
  };
  runInNewContext(ACCOUNT_SCRIPT, {
    document: { documentElement: { lang }, getElementById: (id: string) => byId[id], createElement: (t: string) => new Node(t) },
    fetch, location: { assign: () => {} },
  });
  for (let k = 0; k < 20; k++) await new Promise((ok) => setImmediate(ok));
  return byId["list"]!.children;
}

const owned = { instance_id: "i-own", name: "alpha", address: "https://alpha.example", connected: true, last_seen: "2026-12-30T10:00:00Z", version: "0.1.378", linked_at: "2026-11-01T10:00:00Z" };
const member = { instance_id: "i-mem", name: "beta", address: "https://beta.example", connected: false, role: "member" };
const buttons = (li: Node) => li.querySelectorAll("button").map((b) => b.textContent);
const links = (li: Node) => li.querySelectorAll("a").map((a) => ({ text: a.textContent, href: a.href, label: a.attrs["aria-label"] }));

describe("#3242 account page: member spaces", () => {
  it("lists owned spaces first, then member spaces, each group in the API's order", async () => {
    const rows = await render([{ ...member, name: "m1" }, { ...owned, role: "owner", name: "o1" }, { ...member, name: "m2" }, { ...owned, name: "o2" }]);
    expect(rows.map((li) => li.children[0]!.textContent)).toEqual(["o1", "o2", "m1", "m2"]);
  });

  it("a member space shows the Member label, connected state and an Open link, and nothing owner-only", async () => {
    const [li] = await render([{ ...member, last_seen: "2026-12-30T10:00:00Z", version: "9.9.9", linked_at: "2026-11-01T10:00:00Z" }]);
    const text = li!.textContent;
    expect(text).toContain("Member");
    expect(text).toContain("Not connected");
    expect(text).not.toMatch(/Last seen|Never seen|Version|Linked/);
    expect(buttons(li!)).toEqual([]);
    expect(links(li!)).toEqual([{ text: "Open", href: "https://beta.example", label: "Open beta" }]);
    expect(li!.querySelectorAll("span").some((s) => s.className === "tag" && s.textContent === "Member")).toBe(true);
  });

  it("an owner row, with or without role, keeps release, unlink, last seen, version and linked, and no Member label", async () => {
    for (const row of [owned, { ...owned, role: "owner" }]) {
      const [li] = await render([row]);
      expect(buttons(li!)).toEqual(["Release address", "Unlink"]);
      expect(li!.textContent).toMatch(/Connected · Last seen .* · Version 0\.1\.378 · Linked /);
      expect(li!.textContent).not.toContain("Member");
      expect(links(li!)).toEqual([{ text: "alpha", href: "https://alpha.example", label: undefined }]);
    }
  });

  it("a member space whose address is not https gets no link", async () => {
    const [li] = await render([{ ...member, address: "javascript:alert(1)" }]);
    expect(links(li!)).toEqual([]);
    expect(li!.textContent).toContain("Member");
  });

  it("is in Chinese for a Chinese browser", async () => {
    const [li] = await render([member], "zh-CN");
    expect(li!.textContent).toContain("成员");
    expect(links(li!)).toEqual([{ text: "打开", href: "https://beta.example", label: "打开 beta" }]);
  });

  it("has the new strings in every language", () => {
    for (const m of Object.values(ACCOUNT_MESSAGES)) for (const k of ["member", "open", "open_for"]) expect(m[k]).toBeTruthy();
  });
});
