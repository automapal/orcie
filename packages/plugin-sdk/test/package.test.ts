// [automapal-orcie-be]
import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { checkPackage } from "../src/package.js";
import { countersignPackage, encodeSignatureFile, parseSignatureFile, sha256Hex, signPackage, verifyPackageSignatures } from "../src/signature.js";
import { goodManifest, pkg, tar } from "./tarfix.js";

const author = generateKeyPairSync("ed25519");
const other = generateKeyPairSync("ed25519");
const orcie = generateKeyPairSync("ed25519");
const orcieKeys = [{ kid: "plugins-2026", key: orcie.publicKey }];
const bytes = pkg();
const authorSig = signPackage({ id: "acme-chat", version: "1.0.0", bytes, privateKey: author.privateKey });
const fullSig = countersignPackage({ id: "acme-chat", version: "1.0.0", bytes, signature: authorSig, kid: "plugins-2026", privateKey: orcie.privateKey });

describe("checkPackage", () => {
  it("accepts an unsigned package and returns its manifest, digest and files", () => {
    const r = checkPackage(bytes);
    expect(r).toMatchObject({ ok: true, badge: "unsigned", digest: sha256Hex(bytes), manifest: { id: "acme-chat" } });
    if (r.ok) expect(r.files.map((f) => f.path).sort()).toEqual(["dist/main.js", "orcie-plugin.json"]);
  });

  it("refuses the manifest's problems", () => {
    expect(checkPackage(tar([{ name: "dist/main.js", data: "" }]))).toMatchObject({ ok: false, code: "manifest_missing" });
    expect(checkPackage(tar([{ name: "sub/orcie-plugin.json", data: "{}" }]))).toMatchObject({ ok: false, code: "manifest_missing" });
    expect(checkPackage(pkg(`{"id":"acme-chat","pad":"${"x".repeat(65 * 1024)}"}`))).toMatchObject({ ok: false, code: "manifest_too_large" });
    expect(checkPackage(pkg("{not json"))).toMatchObject({ ok: false, code: "manifest_json" });
    expect(checkPackage(pkg(Buffer.from([0x7b, 0xff, 0x7d]).toString("latin1")))).toMatchObject({ ok: false, code: "manifest_json" });
    const r = checkPackage(pkg(goodManifest({ id: "Bad" })));
    expect(r).toMatchObject({ ok: false, code: "manifest_invalid" });
    if (!r.ok) expect(r.problems?.[0]?.code).toBe("id_invalid");
    expect(checkPackage(pkg(goodManifest({ entry: "dist/other.js" })))).toMatchObject({ ok: false, code: "entry_missing" });
    expect(checkPackage(pkg(goodManifest({ entry: "dist" })))).toMatchObject({ ok: false, code: "manifest_invalid" });
  });

  it("passes tar refusals through", () => {
    expect(checkPackage(tar([{ name: "../x", data: "" }]))).toMatchObject({ ok: false, code: "path_invalid" });
  });

  it("gives each badge", () => {
    expect(checkPackage(bytes, { signature: encodeSignatureFile(authorSig) })).toMatchObject({ ok: true, badge: "unverified", authorKey: authorSig.author.key });
    expect(checkPackage(bytes, { signature: encodeSignatureFile(fullSig), orcieKeys })).toMatchObject({ ok: true, badge: "verified", orcieKid: "plugins-2026" });
    const r = checkPackage(bytes, { signature: encodeSignatureFile(authorSig) });
    expect(r.ok && r.reason).toBeUndefined();
  });

  it("falls back to unverified on an unknown kid or a bad Orcie signature", () => {
    expect(checkPackage(bytes, { signature: encodeSignatureFile(fullSig) })).toMatchObject({ ok: true, badge: "unverified", reason: "orcie_unknown_kid" });
    const wrongKey = [{ kid: "plugins-2026", key: other.publicKey }];
    expect(checkPackage(bytes, { signature: encodeSignatureFile(fullSig), orcieKeys: wrongKey })).toMatchObject({ badge: "unverified", reason: "orcie_signature_invalid" });
    // The author's signature replayed as Orcie's must not verify: the messages carry different purpose tags.
    const replay = { ...authorSig, orcie: { kid: "plugins-2026", sig: authorSig.author.sig } };
    const selfSigned = countersignPackage({ id: "acme-chat", version: "1.0.0", bytes, signature: authorSig, kid: "plugins-2026", privateKey: author.privateKey });
    expect(checkPackage(bytes, { signature: encodeSignatureFile(replay), orcieKeys: [{ kid: "plugins-2026", key: author.publicKey }] })).toMatchObject({ badge: "unverified", reason: "orcie_signature_invalid" });
    expect(checkPackage(bytes, { signature: encodeSignatureFile(selfSigned), orcieKeys })).toMatchObject({ badge: "unverified", reason: "orcie_signature_invalid" });
  });

  it("refuses a signature that doesn't match the package", () => {
    const tampered = pkg(goodManifest({ net: ["api.acme.example", "evil.example"] }));
    expect(checkPackage(tampered, { signature: encodeSignatureFile(authorSig) })).toMatchObject({ ok: false, code: "author_signature_invalid" });
    const otherVersion = pkg(goodManifest({ version: "1.0.1" }));
    const sig = signPackage({ id: "acme-chat", version: "1.0.0", bytes: otherVersion, privateKey: author.privateKey });
    expect(checkPackage(otherVersion, { signature: encodeSignatureFile(sig) })).toMatchObject({ ok: false, code: "author_signature_invalid" });
  });

  it("holds an installed plugin to its pinned author key", () => {
    const pinnedAuthorKey = authorSig.author.key;
    expect(checkPackage(bytes, { pinnedAuthorKey })).toMatchObject({ ok: false, code: "author_key_missing" });
    expect(checkPackage(bytes, { pinnedAuthorKey, signature: encodeSignatureFile(authorSig) })).toMatchObject({ ok: true });
    const theirs = signPackage({ id: "acme-chat", version: "1.0.0", bytes, privateKey: other.privateKey });
    expect(checkPackage(bytes, { pinnedAuthorKey, signature: encodeSignatureFile(theirs) })).toMatchObject({ ok: false, code: "author_key_changed" });
  });

  it("refuses malformed signature files", () => {
    const bad = (s: string): unknown => checkPackage(bytes, { signature: Buffer.from(s) });
    expect(bad("nope")).toMatchObject({ ok: false, code: "signature_malformed" });
    expect(bad(JSON.stringify({ ...authorSig, v: 2 }))).toMatchObject({ code: "signature_malformed" });
    expect(bad(JSON.stringify({ ...authorSig, extra: 1 }))).toMatchObject({ code: "signature_malformed" });
    expect(bad(JSON.stringify({ v: 1, author: { key: "AAAA", sig: authorSig.author.sig } }))).toMatchObject({ code: "signature_malformed" });
    expect(bad(JSON.stringify({ v: 1, author: { key: authorSig.author.key, sig: `${authorSig.author.sig}=` } }))).toMatchObject({ code: "signature_malformed" });
    expect(parseSignatureFile(new Uint8Array(4097).fill(0x20))).toBeUndefined();
    expect(parseSignatureFile(encodeSignatureFile(fullSig))).toEqual(fullSig);
  });

  it("verifyPackageSignatures checks the digest it's given", () => {
    const sig = encodeSignatureFile(authorSig);
    expect(verifyPackageSignatures({ id: "acme-chat", version: "1.0.0", digest: sha256Hex(bytes), signature: sig })).toMatchObject({ ok: true });
    expect(verifyPackageSignatures({ id: "acme-chat", version: "1.0.0", digest: "0".repeat(64), signature: sig })).toMatchObject({ ok: false, code: "author_signature_invalid" });
  });
});
