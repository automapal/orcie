// #1464 acceptance audit [automapal-orcie-be] (lead queue Q76). Issue 1464: one name for it all, "Plugins". Settings → Connectors
// becomes Settings → Plugins (en, zh-CN 插件) with the set hint; the profile block and the add forms say plugin ("Add a plugin by
// address", a Format choice of MCP / OpenAPI); error and status strings say plugin; help and site docs use the same words; a check
// fails on "connector" / 连接器 / 連接器 in en or zh-CN. MCP and OpenAPI appear only in the add-by-address form, never as a section
// name. Route ids, API paths, i18n keys and backend names are unchanged. A plain `it` is a want main meets; `it.fails` is a gap,
// with its reason in the title.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { catalogs } from "../../src/i18n";

const ROOT = join(__dirname, "../../../..");
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const en = catalogs.en as Record<string, string>;
const zh = catalogs["zh-CN"] as Record<string, string>;
const WORD = /connector|连接器|連接器/i;
const HINT_EN = "Plugins give agents tools. Pick which tools each agent may use on its profile.";
const ADD = ["connectors.endpoint.add", "connectors.endpoint.addHeading", "connectors.openapi.open", "connectors.openapi.heading"];
/** Markdown files under a folder, recursively. */
const md = (rel: string): string[] => readdirSync(join(ROOT, rel)).flatMap((f) => {
  const p = join(rel, f);
  return statSync(join(ROOT, p)).isDirectory() ? md(p) : p.endsWith(".md") ? [p] : [];
});
/** Prose only: code spans (audit kinds such as `connector.called`, backend names) are dropped. */
const prose = (s: string) => s.replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "");
const USER_DOCS = [...md("docs/guide"), ...md("docs/guides")];

describe("1. Settings → Connectors is Settings → Plugins, en and zh-CN, with the set hint", () => {
  it("the section is Plugins / 插件 and its lead is the issue's hint", () => {
    expect([en["settings.section.connectors"], zh["settings.section.connectors"]]).toEqual(["Plugins", "插件"]);
    expect(en["connectors.settings.lead"]).toBe(HINT_EN);
    expect(zh["connectors.settings.lead"]).toMatch(/^插件/);
  });
  // Met (Q90) [automapal-orcie-fe-2]: the hint is "Tools for your agents, and which agents use them" (zh-CN 给智能体用的工具…).
  it("the section's nav hint, shown under its name in Settings, does not name it by MCP", () => {
    for (const s of [en["settings.section.connectors.hint"], zh["settings.section.connectors.hint"]]) expect(s).not.toMatch(/MCP/);
  });
});

describe("2. the profile block says Plugins; the add form is \"Add a plugin by address\" with a Format choice", () => {
  it("the profile block's heading is Plugins / 插件", () => {
    expect([en["connectors.title"], zh["connectors.title"]]).toEqual(["Plugins", "插件"]);
    expect(read("apps/web/src/ConnectorsSection.tsx")).toContain('tr("connectors.title")');
  });
  it("the MCP and OpenAPI forms open and head as one add-by-address form, with Format: MCP / OpenAPI", () => {
    for (const k of ADD) expect([k, en[k], zh[k]]).toEqual([k, "Add a plugin by address", "按地址添加插件"]);
    expect([en["connectors.add.format"], en["connectors.add.mcp"], en["connectors.add.openapi"]]).toEqual(["Format", "MCP", "OpenAPI"]);
    expect(zh["connectors.add.format"]).toBe("格式");
  });
  it("no section name says MCP or OpenAPI", () => {
    const names = Object.entries(en).filter(([k]) => /^settings\.section\.[^.]+$/.test(k) || /\.(title|heading)$/.test(k));
    expect(names.filter(([, v]) => /MCP|OpenAPI/.test(v)).map(([k]) => k)).toEqual([]);
  });
});

it("3. error and status strings say plugin: no connector word in any en or zh-CN error or status string", () => {
  const hits = [en, zh].flatMap((c) => Object.entries(c).filter(([k, v]) => /(err|error|failed|Code|status|note|unserved)/i.test(k) && WORD.test(v)).map(([k]) => k));
  expect(hits).toEqual([]);
  expect(Object.keys(en).filter((k) => k.startsWith("connectors.err")).length).toBeGreaterThan(0);
});

describe("4. help and site docs use the same words", () => {
  it("the site says no connector, and the guides point to Settings → Plugins, never Settings → Connectors", () => {
    const site = readdirSync(join(ROOT, "site")).filter((f) => f.endsWith(".html")).map((f) => join("site", f));
    expect(site.length).toBeGreaterThan(0);
    for (const f of site) expect(WORD.test(read(f)), f).toBe(false);
    const all = USER_DOCS.map(read).join("\n");
    expect(all).toContain("Settings → Plugins");
    expect(all).not.toContain("Settings → Connectors");
  });
  // Met (Q90) [automapal-orcie-fe-2]: channels.md (en + zh-CN) and expose-mcp-endpoint.md say plugin; the server's agent-facing
  // error is quoted as code, since its text comes from packages/server and is not prose.
  it("the user guides' prose says plugin, not connector", () => {
    const hits = USER_DOCS.flatMap((f) => prose(read(f)).split("\n").filter((l) => WORD.test(l)).map((l) => `${f}: ${l.trim().slice(0, 60)}`));
    expect(hits).toEqual([]);
  });
});

it("5. a check fails on connector / 连接器 / 連接器 in en or zh-CN strings, and is in the suite", () => {
  const check = read("apps/web/test/i18n/fe3-1464-no-connector-word.test.ts");
  expect(check).toContain("const WORD = /connector|连接器|連接器/i;");
  expect(check).toContain('it.each(["en", "zh-CN"] as const)');
  expect(check).toContain("the guard itself catches each spelling");
  for (const c of [en, zh]) expect(Object.values(c).filter((v) => WORD.test(v))).toEqual([]);
});

it("6. keys, routes and backend names are unchanged: the section id, the i18n keys and /api/mcp-connectors", () => {
  expect(read("apps/web/src/SettingsPage.tsx")).toContain("settings.section.${id}.hint");
  expect(read("apps/web/src/SettingsPage.tsx")).toMatch(/"connectors"/);
  for (const k of ["settings.section.connectors", "connectors.title", ...ADD]) expect(en[k], k).toBeDefined();
  expect(read("apps/web/src/api.ts")).toContain('"/api/mcp-connectors"');
  expect(read("packages/server/src/adapters/http/server.ts")).toContain('"POST /api/mcp-connectors/:name/refresh"');
});
