// #1575 acceptance audit [automapal-orcie-be-3]: one test per criterion of issue 1575 (`orcie plugin publish` refused every
// orcie-plugins folder, since it required the folder name to equal the manifest id), on main as it stands. A criterion main meets
// is a plain test; one it misses is `it.fails` with its reason. The checkout is a temp folder laid out as orcie-plugins is today
// (plugins/hello-notify holds id "hello", slack-notify "slack", webhook-notify "webhook"), and the command runs from its root,
// as in the issue. The orcie-plugins CI (`check-all.mjs --base`) isn't in this repo: what stands in for it is the check an Orcie
// server makes on install, on the package rebuilt from the folder, with the written author key pinned.
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AUTHOR_KEY_FILE, runPluginCli, type PluginCliIo } from "../src/cli.js";
import { packPlugin } from "../src/pack.js";
import { checkPackage } from "../src/package.js";
import { ed25519Raw } from "../src/signature.js";
import { goodManifest } from "./tarfix.js";

const ROOT = join(import.meta.dirname, "../../..");
const LAYOUT = { "hello-notify": "hello", "slack-notify": "slack", "webhook-notify": "webhook" } as const;

let root: string;
let repo: string;
let home: string;
let out: string[];
let ran: { cmd: string; args: readonly string[]; cwd: string }[];
const io = (cwd: string): PluginCliIo => ({
  home, cwd,
  out: (l) => out.push(l), err: (l) => out.push(`ERR ${l}`),
  run: (cmd, args, at) => {
    if (cmd === "gh" && args[0] === "--version") return { status: 0 };
    ran.push({ cmd, args, cwd: at });
    return { status: 0 };
  },
});
const text = (): string => out.join("\n");

function plugin(dir: string, id: string): void {
  mkdirSync(join(dir, "dist"), { recursive: true });
  writeFileSync(join(dir, "orcie-plugin.json"), JSON.stringify(goodManifest({ id })));
  writeFileSync(join(dir, "dist", "main.js"), "export {};\n");
  writeFileSync(join(dir, "README.md"), id);
}
function authorKey(): string {
  const { privateKey } = generateKeyPairSync("ed25519");
  const file = join(home, AUTHOR_KEY_FILE);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, privateKey.export({ type: "pkcs8", format: "pem" }));
  return ed25519Raw(privateKey);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "orcie-d1575-"));
  repo = join(root, "orcie-plugins");
  home = join(root, "home");
  out = []; ran = [];
  for (const [folder, id] of Object.entries(LAYOUT)) plugin(join(repo, "plugins", folder), id);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("#1575 acceptance audit: publish on orcie-plugins folders not named after the id", () => {
  it("1. `orcie plugin publish plugins/<folder> --no-pr` signs each of hello-notify, slack-notify and webhook-notify, and the .sig verifies", () => {
    const pub = authorKey();
    for (const [folder, id] of Object.entries(LAYOUT)) {
      out = [];
      const dir = join(repo, "plugins", folder);
      expect(runPluginCli(["publish", `plugins/${folder}`, "--no-pr"], io(repo)), text()).toBe(0);
      expect(text()).not.toMatch(/not_in_checkout/);
      expect(readdirSync(join(dir, "releases"))).toEqual(["1.0.0.sig"]);
      expect(JSON.parse(readFileSync(join(dir, "author.json"), "utf8"))).toEqual({ v: 1, key: pub });
      const c = checkPackage(packPlugin(dir), { signature: new Uint8Array(readFileSync(join(dir, "releases", "1.0.0.sig"))), pinnedAuthorKey: pub });
      expect(c.ok && c.manifest.id).toBe(id);
    }
    // Nothing lands under a folder named after the id.
    for (const id of Object.values(LAYOUT)) expect(existsSync(join(repo, "plugins", id))).toBe(false);
  });

  it("2. the printed and the run `git add` name the real folder, and the branch and title name the id", () => {
    authorKey();
    expect(runPluginCli(["publish", "plugins/hello-notify", "--no-pr"], io(repo))).toBe(0);
    expect(text()).toContain("wrote plugins/hello-notify/releases/1.0.0.sig and plugins/hello-notify/author.json");
    expect(text()).toMatch(/^ {2}git add plugins\/hello-notify$/m);
    expect(text()).toMatch(/^ {2}git checkout -b publish\/hello-1\.0\.0$/m);
    expect(text()).not.toMatch(/plugins\/hello(\/|$)/m);
    expect(ran).toEqual([]);

    out = [];
    expect(runPluginCli(["publish", "plugins/slack-notify"], io(repo))).toBe(0);
    expect(ran.map((r) => [r.cmd, ...r.args].join(" ")).slice(0, 3)).toEqual([
      "git checkout -b publish/slack-1.0.0", "git add -- plugins/slack-notify", "git commit -m slack 1.0.0",
    ]);
    expect(ran.every((r) => r.cwd === repo)).toBe(true);
  });

  it("3. a folder outside plugins/ of a checkout is still refused, and nothing is written", () => {
    authorKey();
    for (const loose of [join(root, "loose", "hello-notify"), join(repo, "hello-notify"), join(repo, "plugins", "x", "hello-notify")]) {
      out = [];
      plugin(loose, "hello");
      expect(runPluginCli(["publish", loose, "--no-pr"], io(repo)), loose).toBe(1);
      expect(text()).toMatch(/not_in_checkout/);
      expect(existsSync(join(loose, "releases"))).toBe(false);
      expect(existsSync(join(loose, "author.json"))).toBe(false);
    }
    expect(ran).toEqual([]);
  });

  it("4. the guide says plugins/<folder>/, not plugins/<id>/, and that the folder name needn't be the id", () => {
    const guide = readFileSync(join(ROOT, "docs/guide/publish-plugin.md"), "utf8");
    expect(guide).toContain("orcie plugin publish plugins/<folder>");
    expect(guide).toMatch(/folder name doesn't have to be\s+the/);
    expect(guide).not.toContain("plugins/<id>");
  });
});
