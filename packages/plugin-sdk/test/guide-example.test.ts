// #1440 [automapal-orcie-be]: the package docs/guide/first-plugin.md builds passes the install checks, unsigned and signed.
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { checkPackage, encodeSignatureFile, signPackage } from "../src/index.js";
import { tar } from "./tarfix.js";

const dir = fileURLToPath(new URL("../../../docs/guide/examples/hello-notify/", import.meta.url));
const bytes = tar(["orcie-plugin.json", "main.js"].map((name) => ({ name, data: readFileSync(dir + name) })));

describe("#1440 the first-plugin guide's hello package", () => {
  it("passes checkPackage as unsigned, with one notify port", () => {
    const r = checkPackage(bytes);
    expect(r).toMatchObject({ ok: true, badge: "unsigned", manifest: { id: "hello", entry: "main.js", ports: { notify: [{ id: "notes" }] } } });
  });
  it("passes as unverified once signed with an author key", () => {
    const { privateKey } = generateKeyPairSync("ed25519");
    const sig = encodeSignatureFile(signPackage({ id: "hello", version: "1.0.0", bytes, privateKey }));
    expect(checkPackage(bytes, { signature: sig })).toMatchObject({ ok: true, badge: "unverified" });
  });
  it("matches the code and manifest quoted in both guides", () => {
    const main = readFileSync(dir + "main.js", "utf8");
    const manifest = JSON.parse(readFileSync(dir + "orcie-plugin.json", "utf8")) as unknown;
    for (const guide of ["first-plugin.md", "first-plugin.zh-CN.md"]) {
      const md = readFileSync(new URL(`../../${guide}`, `file://${dir}`), "utf8");
      const js = /```js\n([\s\S]*?)\n```/.exec(md)?.[1];
      const json = /```json\n([\s\S]*?)\n```/.exec(md)?.[1];
      expect(js && main.includes(js), guide).toBe(true);
      expect(JSON.parse(json ?? "null"), guide).toEqual(manifest);
    }
  });
});
