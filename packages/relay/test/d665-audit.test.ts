// #665 audit (Q61, "the offline page's step vs the Settings switch"): the page an owner gets when their Orcie can't be reached
// names the real place and the real control, word for word from the web app's own strings (en + zh-CN), and a test stops the two
// drifting apart. The fix (#689) quotes the button #670 made of the old checkbox, "Expose it to the cloud".
// Author: [automapal-orcie-be]
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { NOT_CONNECTED_PAGE } from "../src/client.js";
import { offlinePage, type OfflineKind } from "../src/offline-page.js";

const LANGS = ["en", "zh-CN"] as const;
const KINDS: OfflineKind[] = ["off", "never", "offline"];
const DAY = Date.UTC(2026, 11, 22, 15, 0, 0);
const words = (lang: string) => JSON.parse(readFileSync(new URL(`../../../apps/web/src/i18n/${lang}.json`, import.meta.url), "utf8")) as Record<string, string>;
const web = (p: string) => readFileSync(new URL(`../../../apps/web/src/${p}`, import.meta.url), "utf8");
/** The step's words, with the page's HTML escaping undone (the quotes are curly, so only & < > need it). */
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;/g, "'");

describe("#665 audit: the offline page names the switch the owner sees", () => {
  it("(1) every page, en and zh-CN, quotes the Settings label, the Automapal cloud heading and the button, from the web app's strings", () => {
    for (const lang of LANGS) {
      const w = words(lang);
      for (const k of ["side.settings", "settings.cloud.heading", "settings.cloud.access.expose"]) expect(w[k], `${lang} ${k}`).toBeTruthy();
      for (const kind of KINDS) {
        const t = text(offlinePage(kind, lang, DAY));
        expect(t).toContain(w["side.settings"]);
        expect(t).toContain(w["settings.cloud.heading"]);
        expect(t).toContain(`“${w["settings.cloud.access.expose"]}”`);
      }
    }
  });

  it("(1) the words the owner never sees are gone: no \"turn on cloud access\", no checkbox or tick (en and zh-CN)", () => {
    for (const lang of LANGS) for (const kind of KINDS) {
      const t = text(offlinePage(kind, lang, DAY)).toLowerCase();
      for (const bad of ["turn on cloud access", "checkbox", "tick", "let people reach this orcie", "开启云端访问", "勾选", "复选框"]) expect(t, `${lang} ${kind}`).not.toContain(bad);
    }
    expect(NOT_CONNECTED_PAGE).toContain("Expose it to the cloud"); // the page the Mac's own tunnel client serves when the switch is off
  });

  it("(1) the quoted button is what Settings shows while the Orcie is hidden (the state the \"off\" page is served in)", () => {
    const cloud = web("CloudSection.tsx");
    expect(cloud).toMatch(/data-testid="cloud-access"[^\n]*tr\(exposed \? "settings\.cloud\.access\.hide" : "settings\.cloud\.access\.expose"\)/);
    expect(cloud).toMatch(/const exposed = s\.cloudAccess !== false;/);
    expect(cloud).toMatch(/<h2 [^>]*data-testid="cloud-heading">\{tr\("settings\.cloud\.heading"\)\}<\/h2>/);
  });

  it("(1) the Automapal cloud section lives in Settings > Connections, and Settings shows one section at a time", () => {
    const page = web("SettingsPage.tsx");
    expect(page).toMatch(/connections: \(\) => <>\s*<CloudSection /);
    expect(page).toMatch(/\{sections\[shown\]\(\)\}/);
    expect(words("en")["settings.section.connections"]).toBe("Connections");
    expect(words("zh-CN")["settings.section.connections"]).toBe("连接");
  });

  // Q82 [automapal-orcie-fe-3]: this was the gap (the step said "Settings > Automapal cloud"); the step now names Connections too.
  it("(1) the step names the Connections section: Settings > Connections > Automapal cloud, since Settings opens on one section", () => {
    for (const lang of LANGS) {
      const w = words(lang), t = text(offlinePage("off", lang));
      const settings = t.indexOf(w["side.settings"]!), connections = t.indexOf(w["settings.section.connections"]!, settings), heading = t.indexOf(w["settings.cloud.heading"]!);
      expect(connections, lang).toBeGreaterThan(settings);
      expect(heading, lang).toBeGreaterThan(connections);
    }
  });

  it("(2) a test in offline-page.test.ts reads en.json and zh-CN.json, so the page and the button can't drift apart", () => {
    const t = readFileSync(new URL("./offline-page.test.ts", import.meta.url), "utf8");
    expect(t).toMatch(/#665/);
    expect(t).toMatch(/apps\/web\/src\/i18n\/\$\{lang\}\.json/);
    expect(t).toMatch(/words\["settings\.cloud\.access\.expose"\]/);
    expect(t).toMatch(/for \(const lang of \["en", "zh-CN"\] as const\)/);
  });
});
