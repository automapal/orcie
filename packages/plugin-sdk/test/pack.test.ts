// packPlugin gives the same bytes as the packer it replaced in orcie-plugins tools/check-all.mjs (#1538). [automapal-orcie-be-2]
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gunzipSync } from "node:zlib";
import { afterAll, describe, expect, it } from "vitest";
import { packPlugin, pluginFiles } from "../src/pack.js";
import { checkPackage } from "../src/package.js";
import { readTar } from "../src/tar.js";
import { DEV_ONLY, listFiles, packTar as referencePack } from "./fixtures/check-all-packer.mjs";
import { goodManifest } from "./tarfix.js";

const root = mkdtempSync(join(tmpdir(), "orcie-pack-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const longPath = `dist/${"deep/".repeat(20)}main.js`; // over 100 bytes, so it needs a pax header
function folder(name: string, files: Record<string, string>, exec: string[] = []): string {
  const dir = join(root, name);
  for (const [p, data] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), data);
  }
  for (const p of exec) chmodSync(join(dir, p), 0o755);
  return dir;
}
const reference = (dir: string): Buffer => referencePack(dir, listFiles(dir).filter((f) => !DEV_ONLY.some((re) => re.test(f))));
const sha = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex");

const plain = folder("plain", { "orcie-plugin.json": JSON.stringify(goodManifest()), "dist/main.js": "console.log('hi')\n", "zeta.txt": "z", "Alpha.txt": "A" });
const full = folder("full", {
  "orcie-plugin.json": JSON.stringify(goodManifest()),
  "dist/main.js": "x".repeat(1500),
  "bin/run": "#!/bin/sh\n",
  [longPath]: "long",
  "README.md": "dev", "README.fr.md": "dev", "try.mjs": "dev", "test/a.test.mjs": "dev", "node_modules/m/index.js": "dev",
  "package.json": "{}", "package-lock.json": "{}", "old-1.0.0.orcieplugin": "dev", "dist/1.0.0.sig": "dev",
  // The store's own files, written by publish after it signs. [automapal-orcie-be-4]
  "releases/1.0.0.sig": "store", "releases/notes.txt": "store", "author.json": "{}",
}, ["bin/run"]);

describe("packPlugin", () => {
  it("gives the same bytes as the check-all.mjs packer", () => {
    for (const dir of [plain, full]) expect(Buffer.from(packPlugin(dir)).equals(reference(dir))).toBe(true);
  });

  it("gives the same tar as when it moved (the tar is independent of the zlib version)", () => {
    // Recorded with the check-all.mjs packer at orcie-plugins 8ba8757. A change here changes every package's digest.
    expect(sha(gunzipSync(packPlugin(plain)))).toBe("474fb2035b3042c375acee5b48047274f5cad9af105570f6d4156938a7a595ed");
    expect(sha(gunzipSync(packPlugin(full)))).toBe("c52850ae639f499e2e698a9e32613ed4f17567416f63f9bf0ffc36dd3f41fcc3");
  });

  it("leaves out the dev-only files and sorts the rest", () => {
    expect(pluginFiles(full)).toEqual(["bin/run", longPath, "dist/main.js", "orcie-plugin.json"].sort());
    expect(pluginFiles(plain)).toEqual(["Alpha.txt", "dist/main.js", "orcie-plugin.json", "zeta.txt"]);
  });

  it("leaves out releases/ and author.json, so publishing doesn't change the bytes it signed", () => {
    // publish signs packPlugin(dir), then writes releases/<v>.sig and, the first time, author.json. [automapal-orcie-be-4]
    const dir = folder("published", { "orcie-plugin.json": JSON.stringify(goodManifest()), "dist/main.js": "console.log('hi')\n" });
    const before = packPlugin(dir);
    folder("published", { "releases/1.0.0.sig": "sig", "author.json": "{}" });
    expect(pluginFiles(dir)).toEqual(["dist/main.js", "orcie-plugin.json"]);
    expect(Buffer.from(packPlugin(dir)).equals(Buffer.from(before))).toBe(true);
    // Only at the folder's top: a plugin's own files of those names still go in.
    folder("published", { "dist/releases/a.js": "a", "dist/author.json": "{}" });
    expect(pluginFiles(dir)).toEqual(["dist/author.json", "dist/main.js", "dist/releases/a.js", "orcie-plugin.json"]);
  });

  it("is a package checkPackage accepts, with modes, owner and time fixed", () => {
    const bytes = packPlugin(full);
    expect(bytes[9]).toBe(3);
    expect(checkPackage(bytes)).toMatchObject({ ok: true });
    const t = readTar(gunzipSync(bytes));
    if (!("files" in t)) throw new Error(`refused: ${JSON.stringify(t)}`);
    expect(t.files.map((f) => f.path)).toEqual(pluginFiles(full));
    const tar = gunzipSync(bytes);
    const headers = new Map<string, string>();
    for (let off = 0; off + 512 <= tar.length && tar[off] !== 0; ) {
      const h = tar.subarray(off, off + 512);
      const name = h.subarray(0, 100).toString("utf8").replace(/\0.*$/s, "");
      const size = parseInt(h.subarray(124, 136).toString("ascii"), 8);
      headers.set(name, h.subarray(100, 108).toString("ascii") + "|" + h.subarray(108, 124).toString("ascii") + "|" + h.subarray(136, 148).toString("ascii"));
      off += 512 + Math.ceil(size / 512) * 512;
    }
    expect(headers.get("bin/run")).toBe("0000755\0|0000000\u00000000000\0|00000000000\0");
    expect(headers.get("dist/main.js")).toBe("0000644\0|0000000\u00000000000\0|00000000000\0");
    expect(headers.has("PaxHeader") && headers.has("long-path")).toBe(true);
  });
});
