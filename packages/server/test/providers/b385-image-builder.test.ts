// #385: the real image builder, with a stub `docker` on PATH. [automapal-orcie-be]
import { chmodSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createImageBuilder } from "../../src/provider-image-builder.js";

const old = process.env["PATH"]; let dir = "";
afterEach(() => { process.env["PATH"] = old; rmSync(dir, { recursive: true, force: true }); });
function setup(dockerBody: string) {
  dir = mkdtempSync(join(process.env["TMPDIR_EXEC"] ?? tmpdir(), "bld-"));
  writeFileSync(join(dir, "docker"), `#!/bin/sh\n${dockerBody}\n`); chmodSync(join(dir, "docker"), 0o755);
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ keep: 1 }));
  process.env["PATH"] = `${dir}:${old}`;
}
describe("image builder", () => {
  it("builds, records the image in settings, reports the steps in order and calls onBuilt", async () => {
    setup("exit 0");
    const steps: number[] = []; const built: string[] = [];
    await createImageBuilder({ root: dir, dataDir: dir, buildId: "b1", onBuilt: (id, img) => built.push(`${id} ${img}`) })("gemini", (s) => steps.push(s));
    expect(steps).toEqual([0, 1, 2, 3]);
    expect(built).toHaveLength(1); expect(built[0]).toMatch(/^gemini orcie-agent-gemini/);
    expect(JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"))).toMatchObject({ keep: 1, geminiImage: expect.any(String) });
  });
  it("a failing docker build rejects in plain words and registers nothing", async () => {
    setup('[ "$1" = build ] && exit 1; exit 0');
    const built: string[] = [];
    await expect(createImageBuilder({ root: dir, dataDir: dir, onBuilt: (id) => built.push(id) })("openai", () => {})).rejects.toMatchObject({ code: "build_failed", message: expect.stringMatching(/build failed/) });
    expect(built).toEqual([]);
    expect(JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"))).toEqual({ keep: 1 });
  });
  it("no Docker answering is a plain note", async () => {
    setup("exit 1");
    await expect(createImageBuilder({ root: dir, dataDir: dir, onBuilt: () => {} })("openai", () => {})).rejects.toMatchObject({ code: "build_failed", message: expect.stringMatching(/Docker isn't answering/) });
  });
  it("a missing image after the build is verify_failed", async () => {
    setup('[ "$1" = image ] && exit 1; exit 0');
    await expect(createImageBuilder({ root: dir, dataDir: dir, onBuilt: () => {} })("gemini", () => {})).rejects.toMatchObject({ code: "verify_failed" });
  });
});
