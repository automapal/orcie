// Every `orcie` command the web shows, checked against how it runs on a Linux server install. There every command is
// `sudo orcie …` (the launcher refuses it otherwise: "use sudo orcie <cmd>"), while a Mac runs the same command without sudo.
// So a command the web prints comes with its server form, and a server-only one with its plain form, unless this file says why
// not. A new command in a catalog or in src fails here until it is listed. Author: automapal-orcie-frontend.
import { act, render, screen } from "@testing-library/react";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Api } from "../../src/api";
import { bothText, serverForm } from "../../src/commands";
import { catalogs, LOCALES, setLocale } from "../../src/i18n";
import { SignedOut } from "../../src/SignedOut";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const ROOT = join(__dirname, "../..");

/** The launcher's own list of commands (the `case "$cmd" in setup|up|… ) ;;` line in ./orcie). */
const LAUNCHER = (() => {
  const line = readFileSync(join(ROOT, "..", "..", "orcie"), "utf8").split("\n").find((l) => /^\s*setup\|up\|/.test(l));
  return new Set(line!.trim().replace(/\)\s*;;\s*$/, "").split("|"));
})();

// A command as the first two words after `orcie` ("lan status", "2fa setup-code", "provider signin"); `sudo` and `./` kept apart.
const MENTION = /(sudo |\.\/)?orcie ([a-z0-9][a-z0-9-]*)( [a-z0-9][a-z0-9-]*)?/g;
type Mention = { readonly form: "plain" | "sudo" | "folder"; readonly cmd: string; readonly sub: string };
function mentions(text: string): Mention[] {
  return [...text.matchAll(MENTION)].map((m) => ({ form: m[1] === "sudo " ? "sudo" : m[1] === "./" ? "folder" : "plain", cmd: `orcie ${m[2]}${m[3] ?? ""}`, sub: m[2]! }));
}

/** Catalog entries that show a command in one form only, and why that is right. */
const ONE_FORM: Readonly<Record<string, string>> = {
  "doctor.fix.vm.unreadable": "Colima's VM: a Mac only, never a server install",
  "doctor.fix.localhost": "Docker Desktop: a Mac or Windows only",
  "doctor.fix.lan.noLanInterface": "a point-to-point (/32) interface is a cloud VM, so a server install only: `sudo orcie signin`",
  "notice.reason.browser.wrong_profile": "`orcie up` loads the Colima profile on a Mac; the sentence gives the server its own `sudo orcie doctor`",
};

/** Every command literal in src, by file. A new one fails until it's here with how it reaches the page. */
const SOURCE: Readonly<Record<string, readonly string[]>> = {
  "src/App.tsx": ["orcie 2fa-reset"],
  "src/CloudSection.tsx": ["orcie status"],
  "src/LanSection.tsx": ["orcie lan off"],
  "src/Providers.tsx": ["orcie provider signin", "sudo orcie provider signin claude", "orcie provider signin claude", "orcie provider signin gemini"],
  "src/SettingsPage.tsx": ["orcie signin", "./orcie signin"],
  "src/SignedOut.tsx": ["orcie signin", "./orcie signin", "orcie lan link", "orcie signin", "sudo orcie signin"],
  "src/notEncrypted.ts": ["orcie status"],
  "src/TailscaleSection.tsx": ["orcie public tailscale on", "orcie public tailscale link"],
  "src/TwoFactor.tsx": ["orcie 2fa-reset", "orcie 2fa setup-code"],
  // Only npm and brew installs check for updates (cli/update.ts checksUpdates): a server install never shows this notice.
  "src/api.ts": ["orcie update", "orcie update"],
};
// Setup runs these itself on a server install (`sudo orcie setup` links, turns the LAN on, makes the link and offers two-step),
// so the web never tells anyone to run them. Each place below is the one state setup doesn't cover, and the only way out of it.
const HIDDEN = /(?:^|[^a-z-])orcie (connect|lan on|lan link|2fa enroll)\b/;
const HIDDEN_KEPT: Readonly<Record<string, string>> = {
  "doctor.fix.lan.notLinked": "shown only when setup's link failed; setup's own ending names `sudo orcie connect` for it (#180)",
  "src/SignedOut.tsx": "the plain-http home page: once the 2 h session ends, `lan link` is the only way back in there (D136)",
};

/** Files whose plain commands are shown with their server form some other way than ./commands. */
const PAIRED_IN_FILE: ReadonlySet<string> = new Set(["src/api.ts"]);

function sourceCommands(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(f) ? [p] : []; });
  for (const abs of walk(join(ROOT, "src"))) {
    const file = abs.slice(ROOT.length + 1).replace(/\\/g, "/");
    const src = ts.createSourceFile(file, readFileSync(abs, "utf8"), ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const visit = (n: ts.Node) => {
      if ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n) || ts.isJsxText(n))
        && /(^|[\s`(])(sudo |\.\/)?orcie [a-z0-9]/.test(n.text)) (out[file] ??= []).push(n.text.trim());
      n.forEachChild(visit);
    };
    visit(src);
  }
  return out;
}

describe("the orcie commands the web shows", () => {
  const entries = LOCALES.flatMap((l) => Object.entries(catalogs[l] as Record<string, unknown>).map(([k, v]) => ({ l, k, text: typeof v === "string" ? v : Object.values(v as Record<string, string>).join("\n") })));

  it("every command in the catalogs and in src is one the launcher knows", () => {
    const all = [...entries.flatMap((e) => mentions(e.text)), ...Object.values(sourceCommands()).flat().flatMap(mentions)];
    expect(all.length).toBeGreaterThan(30);
    expect(all.filter((m) => !LAUNCHER.has(m.sub)).map((m) => m.cmd)).toEqual([]);
  });

  it("a catalog entry that shows a command shows its server form too (and a server-only one its plain form)", () => {
    const missing = entries.filter((e) => !ONE_FORM[e.k]).flatMap((e) => {
      const ms = mentions(e.text);
      const has = (form: Mention["form"], cmd: string) => ms.some((m) => m.form === form && m.cmd === cmd);
      return ms.flatMap((m) => m.form === "plain" && !has("sudo", m.cmd) ? [`${e.l} ${e.k}: ${m.cmd} without sudo ${m.cmd}`]
        : m.form === "sudo" && !has("plain", m.cmd) ? [`${e.l} ${e.k}: sudo ${m.cmd} without ${m.cmd}`] : []);
    });
    expect(missing).toEqual([]);
  });

  it("ONE_FORM names only entries that exist and show a command", () => {
    for (const k of Object.keys(ONE_FORM)) expect(mentions(String((catalogs.en as Record<string, unknown>)[k] ?? "")).length, k).toBeGreaterThan(0);
  });

  it("src holds exactly the listed command literals, and each file shows plain ones with their server form", () => {
    const found = sourceCommands();
    expect(found).toEqual(SOURCE);
    for (const [file, cmds] of Object.entries(found)) {
      if (!cmds.some((c) => mentions(c).some((m) => m.form === "plain")) || PAIRED_IN_FILE.has(file)) continue;
      expect(readFileSync(join(ROOT, file), "utf8"), `${file} shows a plain command: use ./commands`).toMatch(/from "\.\/commands"/);
    }
  });

  it("no catalog entry or src file hints at a command setup already runs, outside HIDDEN_KEPT", () => {
    const inCatalogs = entries.filter((e) => !HIDDEN_KEPT[e.k] && HIDDEN.test(e.text)).map((e) => `${e.l} ${e.k}`);
    const inSrc = Object.entries(sourceCommands()).filter(([f, cs]) => !HIDDEN_KEPT[f] && cs.some((c) => HIDDEN.test(c))).map(([f]) => f);
    expect([...inCatalogs, ...inSrc]).toEqual([]);
    expect(HIDDEN.test("sudo orcie lan link")).toBe(true);
    expect(HIDDEN.test("sudo orcie lan off")).toBe(false);
  });

  it("the shared helper words both forms, in English and Chinese", () => {
    expect(serverForm("orcie doctor")).toBe("sudo orcie doctor");
    expect(bothText("orcie doctor")).toBe("orcie doctor (on a server install: sudo orcie doctor)");
    act(() => setLocale("zh-CN"));
    expect(bothText("orcie doctor")).toBe("orcie doctor（服务器安装：sudo orcie doctor）");
  });

  it("the sign-in page offers sudo orcie signin; the plain-http home page both forms of the link; the https one neither", async () => {
    const api = (m: { google: boolean; lan?: boolean }) => ({ authMethods: vi.fn(async () => m) }) as unknown as Api;
    const { unmount } = render(<SignedOut api={api({ google: false })} />);
    expect(screen.getByTestId("signin-alt-server")).toHaveTextContent("On a Linux server install, run sudo orcie signin");
    unmount();
    const plain = render(<SignedOut api={api({ google: false, lan: true })} />);
    const card = await screen.findByTestId("signin-lan-card");
    expect(card).toHaveTextContent("Run on the server:sudo orcie lan link");
    expect(card).toHaveTextContent("On a Mac, without sudo:orcie lan link");
    plain.unmount();
    render(<SignedOut api={api({ google: true, lan: true })} />);
    expect(await screen.findByTestId("google-signin")).toBeInTheDocument();
    expect(screen.getByTestId("signed-out")).not.toHaveTextContent("orcie");
  });
});
