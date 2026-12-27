// `orcie plugin keygen | pack | publish` (#1538, docs/design/plugin-store.md §4.1) and the §4.2 version rules. [automapal-orcie-be-2]
import { createPrivateKey, generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AUTHOR_KEY_FILE, publishedState, runPluginCli, versionRule, type PluginCliIo } from "../src/cli.js";
import { packPlugin } from "../src/pack.js";
import { checkPackage } from "../src/package.js";
import { ed25519Raw, parseSignatureFile, signPackage, encodeSignatureFile } from "../src/signature.js";
import { goodManifest } from "./tarfix.js";

describe("versionRule (§4.2)", () => {
  it("takes a first version, and any new version above the rest", () => {
    expect(versionRule("1.0.0", [])).toBeUndefined();
    expect(versionRule("0.1.0", [])).toBeUndefined();
    expect(versionRule("1.0.1", ["1.0.0"])).toBeUndefined();
    expect(versionRule("2.0.0", ["1.0.0", "1.4.0"])).toBeUndefined();
  });

  it("takes a fix in an older major that is above everything in that major", () => {
    expect(versionRule("1.4.1", ["1.4.0", "2.0.0"])).toBeUndefined();
    expect(versionRule("1.10.0", ["1.9.0", "2.0.0"])).toBeUndefined(); // compared as numbers, not text
  });

  it("refuses prereleases, build tags and what isn't semver", () => {
    for (const v of ["1.0.0-beta.1", "1.0.0+build", "v1.0.0", "1.0", "01.0.0", "1.0.0 "]) expect(versionRule(v, [])?.code).toBe("version_invalid");
  });

  it("refuses a version that is already published", () => {
    expect(versionRule("1.0.0", ["1.0.0"])?.code).toBe("version_exists");
  });

  it("refuses going backwards inside a major", () => {
    expect(versionRule("1.3.0", ["1.4.0", "2.0.0"])?.code).toBe("version_backwards");
    expect(versionRule("1.4.0", ["1.4.1"])?.code).toBe("version_backwards");
  });

  it("refuses a new major below a published one", () => {
    expect(versionRule("1.0.0", ["2.0.0"])?.code).toBe("version_backwards");
    expect(versionRule("2.0.0", ["1.0.0", "3.0.0"])?.code).toBe("version_backwards");
  });
});

let root: string;
let home: string;
let out: string[];
let ran: { cmd: string; args: readonly string[]; cwd: string }[];
let gh: boolean;
let failAt: string | undefined;
const io = (): PluginCliIo => ({
  home, cwd: root,
  out: (l) => out.push(l), err: (l) => out.push(`ERR ${l}`),
  run: (cmd, args, cwd) => {
    if (cmd === "gh" && args[0] === "--version") return { status: gh ? 0 : null };
    ran.push({ cmd, args, cwd });
    return { status: failAt !== undefined && args.join(" ").startsWith(failAt) ? 1 : 0 };
  },
});
const cli = (...args: string[]): number => runPluginCli(args, io());
const text = (): string => out.join("\n");

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "orcie-plugin-cli-"));
  home = join(root, "home");
  out = []; ran = []; gh = false; failAt = undefined;
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** An orcie-plugins checkout with one plugin folder, `plugins/<folder>` (the id unless named otherwise). */
function checkout(over: Record<string, unknown> = {}, extra: Record<string, string> = {}, folder?: string): string {
  const m = goodManifest(over);
  const dir = join(root, "orcie-plugins", "plugins", folder ?? String(m["id"]));
  const files = { "orcie-plugin.json": JSON.stringify(m), "dist/main.js": "export {};\n", "README.md": "dev", ...extra };
  for (const [p, data] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), data);
  }
  return dir;
}
const keyFile = (): string => join(home, AUTHOR_KEY_FILE);
function keyAt(path: string): string {
  const { privateKey } = generateKeyPairSync("ed25519");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, privateKey.export({ type: "pkcs8", format: "pem" }));
  return ed25519Raw(privateKey);
}

describe("orcie plugin keygen", () => {
  it("writes an Ed25519 key at ~/.config/orcie/plugin-author.key, mode 0600, and prints its public key", () => {
    expect(cli("keygen")).toBe(0);
    const path = keyFile();
    expect(path).toBe(join(home, ".config", "orcie", "plugin-author.key"));
    if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
    const pem = readFileSync(path, "utf8");
    expect(pem).toContain("BEGIN PRIVATE KEY");
    const pub = ed25519Raw(createPrivateKey(pem));
    expect(text()).toContain(pub);
  });

  it("refuses to overwrite a key that is there", () => {
    const pub = keyAt(keyFile());
    const before = readFileSync(keyFile(), "utf8");
    expect(cli("keygen")).toBe(1);
    expect(readFileSync(keyFile(), "utf8")).toBe(before);
    expect(text()).toMatch(/already/);
    expect(text()).not.toContain(pub);
  });

  it("writes to --key when given", () => {
    const path = join(root, "keys", "mine.key");
    expect(cli("keygen", "--key", path)).toBe(0);
    expect(existsSync(path)).toBe(true);
    expect(existsSync(keyFile())).toBe(false);
  });
});

describe("orcie plugin pack", () => {
  it("writes <id>-<version>.orcieplugin with packPlugin's bytes", () => {
    const dir = checkout();
    expect(cli("pack", dir)).toBe(0);
    const file = join(root, "acme-chat-1.0.0.orcieplugin");
    expect(Buffer.from(readFileSync(file)).equals(Buffer.from(packPlugin(dir)))).toBe(true);
    expect(text()).toContain("acme-chat-1.0.0.orcieplugin");
  });

  it("refuses a folder that wouldn't pass checkPackage, and writes nothing", () => {
    const dir = checkout({ orcieApi: ">=1" });
    expect(cli("pack", dir)).toBe(1);
    expect(text()).toMatch(/manifest_invalid/);
    expect(existsSync(join(root, "acme-chat-1.0.0.orcieplugin"))).toBe(false);
  });

  it("needs a folder", () => {
    expect(cli("pack")).toBe(1);
    expect(text()).toMatch(/Usage/);
  });
});

describe("author.json and releases/ stay out of the package", () => {
  it("packs the same bytes before and after a publish writes them", () => {
    const dir = checkout();
    const before = Buffer.from(packPlugin(dir));
    keyAt(keyFile());
    expect(cli("publish", dir, "--no-pr")).toBe(0);
    expect(existsSync(join(dir, "author.json"))).toBe(true);
    expect(Buffer.from(packPlugin(dir)).equals(before)).toBe(true);
  });
});

describe("orcie plugin publish", () => {
  it("writes releases/<version>.sig that verifies against the rebuilt package, and author.json on the first publish", () => {
    const dir = checkout();
    const pub = keyAt(keyFile());
    expect(cli("publish", dir, "--no-pr")).toBe(0);
    const sig = readFileSync(join(dir, "releases", "1.0.0.sig"));
    expect(parseSignatureFile(sig)?.author.key).toBe(pub);
    const c = checkPackage(packPlugin(dir), { signature: sig, pinnedAuthorKey: pub });
    expect(c.ok && c.badge).toBe("unverified"); // author-signed; the Orcie counter-signature comes at review
    expect(JSON.parse(readFileSync(join(dir, "author.json"), "utf8"))).toEqual({ v: 1, key: pub });
    expect(publishedState(dir)).toEqual({ ok: true, versions: ["1.0.0"], authorKey: pub });
  });

  it("never writes a package file into the checkout", () => {
    const dir = checkout();
    keyAt(keyFile());
    expect(cli("publish", dir, "--no-pr")).toBe(0);
    const all = (d: string): string[] => readdirSync(d, { recursive: true }) as string[];
    expect(all(join(root, "orcie-plugins")).filter((f) => f.endsWith(".orcieplugin"))).toEqual([]);
  });

  it("signs with --key", () => {
    const dir = checkout();
    const path = join(root, "other.key");
    const pub = keyAt(path);
    expect(cli("publish", dir, "--key", path, "--no-pr")).toBe(0);
    expect(parseSignatureFile(readFileSync(join(dir, "releases", "1.0.0.sig")))?.author.key).toBe(pub);
  });

  it("asks for keygen when there is no key", () => {
    const dir = checkout();
    expect(cli("publish", dir, "--no-pr")).toBe(1);
    expect(text()).toMatch(/orcie plugin keygen/);
    expect(existsSync(join(dir, "releases"))).toBe(false);
  });

  it("refuses a key that isn't Ed25519", () => {
    const dir = checkout();
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    mkdirSync(dirname(keyFile()), { recursive: true });
    writeFileSync(keyFile(), privateKey.export({ type: "pkcs8", format: "pem" }));
    expect(cli("publish", dir, "--no-pr")).toBe(1);
    expect(text()).toMatch(/Ed25519/);
  });

  it("refuses a later version signed by another key than author.json", () => {
    const dir = checkout();
    keyAt(keyFile());
    expect(cli("publish", dir, "--no-pr")).toBe(0);
    writeFileSync(join(dir, "orcie-plugin.json"), JSON.stringify(goodManifest({ version: "1.1.0" })));
    const other = join(root, "other.key");
    keyAt(other);
    expect(cli("publish", dir, "--key", other, "--no-pr")).toBe(1);
    expect(text()).toMatch(/author_key_changed/);
    expect(existsSync(join(dir, "releases", "1.1.0.sig"))).toBe(false);
  });

  it("takes a later version signed by the same key", () => {
    const dir = checkout();
    keyAt(keyFile());
    expect(cli("publish", dir, "--no-pr")).toBe(0);
    writeFileSync(join(dir, "orcie-plugin.json"), JSON.stringify(goodManifest({ version: "1.1.0" })));
    expect(cli("publish", dir, "--no-pr")).toBe(0);
    expect(publishedState(dir)).toMatchObject({ ok: true, versions: ["1.0.0", "1.1.0"] });
  });

  it("applies the version rules to what releases/ already has", () => {
    const dir = checkout();
    keyAt(keyFile());
    expect(cli("publish", dir, "--no-pr")).toBe(0);
    out = [];
    expect(cli("publish", dir, "--no-pr")).toBe(1);
    expect(text()).toMatch(/version_exists/);
    writeFileSync(join(dir, "orcie-plugin.json"), JSON.stringify(goodManifest({ version: "0.9.0" })));
    expect(cli("publish", dir, "--no-pr")).toBe(1);
    expect(text()).toMatch(/version_backwards/);
  });

  it("refuses a prerelease", () => {
    const dir = checkout({ version: "1.0.0-beta.1" });
    keyAt(keyFile());
    expect(cli("publish", dir, "--no-pr")).toBe(1);
    expect(text()).toMatch(/version_invalid/);
  });

  it("refuses a package checkPackage refuses (orcieApi the SDK can't parse)", () => {
    const dir = checkout({ orcieApi: "^1 || ^2" });
    keyAt(keyFile());
    expect(cli("publish", dir, "--no-pr")).toBe(1);
    expect(text()).toMatch(/manifest_invalid/);
    expect(existsSync(join(dir, "releases"))).toBe(false);
  });

  it("refuses a folder whose parent isn't plugins/ of a checkout", () => {
    keyAt(keyFile());
    const dir = checkout();
    const elsewhere = join(root, "loose", "acme-chat");
    mkdirSync(elsewhere, { recursive: true });
    for (const f of ["orcie-plugin.json"]) writeFileSync(join(elsewhere, f), readFileSync(join(dir, f)));
    mkdirSync(join(elsewhere, "dist"));
    writeFileSync(join(elsewhere, "dist", "main.js"), "export {};\n");
    expect(cli("publish", elsewhere, "--no-pr")).toBe(1);
    expect(text()).toMatch(/not_in_checkout/);
    expect(existsSync(join(elsewhere, "releases"))).toBe(false);
  });

  // #1575: orcie-plugins folders aren't named after the id (hello-notify holds id "hello").
  it("publishes a folder whose name isn't the manifest id, and adds that folder", () => {
    const dir = checkout({ id: "hello" }, {}, "hello-notify");
    keyAt(keyFile());
    expect(cli("publish", dir, "--no-pr")).toBe(0);
    expect(existsSync(join(dir, "releases", "1.0.0.sig"))).toBe(true);
    expect(existsSync(join(dir, "author.json"))).toBe(true);
    expect(text()).toContain("plugins/hello-notify/releases/1.0.0.sig");
    expect(text()).toContain("git add plugins/hello-notify");
    expect(text()).toContain("git checkout -b publish/hello-1.0.0");
    expect(text()).not.toContain("plugins/hello/");
    expect(text()).not.toMatch(/git add plugins\/hello$/m);
  });

  // #1575 [automapal-orcie-be-2]: only the parent has to be plugins/; the checkout can sit anywhere, and the path can be relative.
  it("publishes plugins/<folder> of a checkout deep in the path, given relative", () => {
    const repo = join(root, "work", "clones", "orcie-plugins");
    const dir = join(repo, "plugins", "hello-notify");
    mkdirSync(join(dir, "dist"), { recursive: true });
    writeFileSync(join(dir, "orcie-plugin.json"), JSON.stringify(goodManifest({ id: "hello" })));
    writeFileSync(join(dir, "dist", "main.js"), "export {};\n");
    keyAt(keyFile());
    gh = true;
    expect(cli("publish", join("work", "clones", "orcie-plugins", "plugins", "hello-notify"))).toBe(0);
    expect(existsSync(join(dir, "releases", "1.0.0.sig"))).toBe(true);
    expect(ran[1]!.args).toEqual(["add", "--", "plugins/hello-notify"]);
    expect(ran.every((r) => r.cwd === repo)).toBe(true);
  });

  it("with gh, runs git add on the real folder name", () => {
    const dir = checkout({ id: "hello" }, {}, "hello-notify");
    keyAt(keyFile());
    gh = true;
    expect(cli("publish", dir)).toBe(0);
    expect(ran[1]!.args).toEqual(["add", "--", "plugins/hello-notify"]);
    expect(ran[0]!.args).toEqual(["checkout", "-b", "publish/hello-1.0.0"]);
  });

  it("refuses when releases/ has versions but there is no author.json", () => {
    const dir = checkout();
    const { privateKey } = generateKeyPairSync("ed25519");
    mkdirSync(join(dir, "releases"));
    writeFileSync(join(dir, "releases", "0.9.0.sig"), encodeSignatureFile(signPackage({ id: "acme-chat", version: "0.9.0", bytes: new Uint8Array([1]), privateKey })));
    keyAt(keyFile());
    expect(cli("publish", dir, "--no-pr")).toBe(1);
    expect(text()).toMatch(/author_json_missing/);
  });

  it("refuses an author.json that isn't {v:1,key}", () => {
    const dir = checkout({}, { "author.json": "{\"key\":42}" });
    keyAt(keyFile());
    expect(cli("publish", dir, "--no-pr")).toBe(1);
    expect(text()).toMatch(/author_json_invalid/);
  });

  it("without gh, prints the commit and PR commands and runs nothing", () => {
    const dir = checkout();
    keyAt(keyFile());
    expect(cli("publish", dir)).toBe(0);
    expect(ran).toEqual([]);
    expect(text()).toContain("git checkout -b publish/acme-chat-1.0.0");
    expect(text()).toContain("git add plugins/acme-chat");
    expect(text()).toContain("gh pr create");
  });

  it("with gh, runs git and gh in the checkout", () => {
    const dir = checkout();
    keyAt(keyFile());
    gh = true;
    expect(cli("publish", dir)).toBe(0);
    const cwd = join(root, "orcie-plugins");
    expect(ran.map((r) => `${r.cmd} ${r.args[0]}`)).toEqual(["git checkout", "git add", "git commit", "git push", "gh pr"]);
    expect(ran.every((r) => r.cwd === cwd)).toBe(true);
    expect(ran[1]!.args).toEqual(["add", "--", "plugins/acme-chat"]);
  });

  it("with gh and --no-pr, only prints", () => {
    const dir = checkout();
    keyAt(keyFile());
    gh = true;
    expect(cli("publish", dir, "--no-pr")).toBe(0);
    expect(ran).toEqual([]);
  });

  it("stops at the first command that fails and says what is left", () => {
    const dir = checkout();
    keyAt(keyFile());
    gh = true;
    failAt = "push";
    expect(cli("publish", dir)).toBe(1);
    expect(ran.map((r) => r.args[0])).toEqual(["checkout", "add", "commit", "push"]);
    expect(text()).toContain("gh pr create");
  });
});

describe("runPluginCli", () => {
  it("prints usage for no or an unknown command", () => {
    expect(cli()).toBe(1);
    expect(cli("help")).toBe(0);
    expect(cli("frob")).toBe(1);
    expect(text()).toMatch(/keygen/);
  });

  it("refuses an unknown flag", () => {
    expect(cli("keygen", "--force")).toBe(1);
  });
});
