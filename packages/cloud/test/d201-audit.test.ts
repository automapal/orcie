// #201 audit (Q54, "D84/D86 device-code phishing: show the approver's account on /link") [automapal-orcie-fe-3]: one test per
// criterion, against main as it is, in en and zh-CN. A plain `it` is a criterion main meets; an `it.fails` would mark a gap,
// with the reason on the line above it. The cloud's half: the approve screen names the account that will own the Orcie. The
// instance's half (the linked notice, Settings "Show full address") is packages/server/test/cloud/d201-audit.test.ts and
// apps/web/test/app/d201-audit.test.tsx.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { pageParts } from "../src/web.js";

const OWNER = { en: (e: string) => `This Orcie will be owned by <b>${e}</b>.`, "zh-CN": (e: string) => `这个 Orcie 将归 <b>${e}</b> 所有。` };
const ASKS = { en: "An Orcie instance asks to be registered", "zh-CN": "一个 Orcie 实例请求注册" };
const ONLY = { en: "Only continue if you just", "zh-CN": "只有在你刚刚" };
const base = { name: "alice", nameDomain: "orcie.example", fingerprint: "AbCd1234" };

describe.each(["en", "zh-CN"] as const)("#201 audit (%s)", (lang) => {
  it("#201: the approve screen names the owning account on its own line, first, before the request and the key", () => {
    const html = pageParts.register(lang, { ...base, email: "owner@example.com" });
    expect(html.startsWith(`<p class="owner">${OWNER[lang]("owner@example.com")}</p>`)).toBe(true);
    expect(html.indexOf("owner@example.com")).toBeLessThan(html.indexOf("AbCd1234"));
    expect(html.indexOf("owner@example.com")).toBeLessThan(html.indexOf("alice.orcie.example"));
    expect(html.indexOf("owner@example.com")).toBeLessThan(html.indexOf(ASKS[lang]));
  });

  it("#201: the full address is shown, not masked, and markup in it is escaped", () => {
    const html = pageParts.register(lang, { ...base, email: `ann.smith+<i>x</i>"@example.com` });
    expect(html).toContain(OWNER[lang]("ann.smith+&lt;i&gt;x&lt;/i&gt;&quot;@example.com"));
    expect(html).not.toContain("<i>x</i>");
    expect(html).not.toContain("•");
  });

  it("#201: the owner line stays with the typed-code (link) and Connect warnings", () => {
    for (const warn of ["link", "connect"] as const) {
      const html = pageParts.register(lang, { ...base, email: "owner@example.com", warn });
      expect(html).toContain(OWNER[lang]("owner@example.com"));
      expect(html.indexOf(OWNER[lang]("owner@example.com"))).toBeLessThan(html.indexOf(ONLY[lang]));
    }
  });

  it("#201: no owner line when there is no signed-in account to name (nothing invented)", () => {
    expect(pageParts.register(lang, base)).not.toContain('class="owner"');
  });
});

describe("#201 audit: the wire and the tests", () => {
  it("#201: the approve page passes the signed-in account's email, and a test checks it comes before Deny and Approve", () => {
    const web = readFileSync(resolve(__dirname, "../src/web.ts"), "utf8");
    expect(web).toContain("pageParts.register(lang(res), { email: who?.email");
    const t = readFileSync(resolve(__dirname, "web.test.ts"), "utf8");
    expect(t).toContain('expect(html.indexOf("This Orcie will be owned by")).toBeLessThan(html.indexOf(\'value="deny"\'))');
    const e = readFileSync(resolve(__dirname, "d137-email-web.test.ts"), "utf8");
    expect(e).toContain("这个 Orcie 将归 ${owner} 所有。");
  });
});
