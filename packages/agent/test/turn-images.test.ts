// D63, owner's report (2026-12-05): a screenshot sent to an agent never reached the model. The server now sends up to 4 images
// with the turn; the agent service saves them in the agent's own storage, named by id only, and hands the paths to the runner:
// Claude opens them with Read (the turn says where), Codex gets them as `-i` image input.
import { once } from "node:events";
import { mkdtempSync, readFileSync, realpathSync, readdirSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { imagesNote, toolAllowed, withDecide, type RunInput, type TurnFn } from "../src/claude.js";
import { CODEX_MODELS, codexArgs } from "../src/codex.js";
import { createAgentService } from "../src/service.js";

const TOKEN = "t".repeat(32);
const ID = "f_abcdefghijklmnopqrstuv";
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 9, 9]);

let server: ReturnType<typeof createAgentService> | undefined;
let dir: string | undefined;
afterEach(() => { server?.close(); server = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = undefined; });

async function start() {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "orcie-img-")));
  const got: RunInput[] = [];
  const runner: TurnFn = async function* (input) { got.push(input); yield { type: "text", text: "ok" }; };
  server = createAgentService({ token: TOKEN, filesDir: join(dir, "files"), runner: withDecide(runner, toolAllowed) });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = async (body: unknown) => { const r = await fetch(`${url}/turn`, { method: "POST", headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" }, body: JSON.stringify(body) }); await r.text(); return r.status; };
  return { got, post, files: join(dir, "files") };
}

describe("images in a turn (D63)", () => {
  it("are saved in the agent's storage by id and passed to the runner as paths", async () => {
    const s = await start();
    expect(await s.post({ prompt: "whats this", model: "m", images: [{ id: ID, contentType: "image/png", data: png.toString("base64") }] })).toBe(200);
    const p = join(s.files, `${ID}-image.png`);
    expect(s.got[0]!.images).toEqual([p]);
    expect(readFileSync(p)).toEqual(png);
  });
  it("refuses more than 4, a bad id, an unshown kind, bad base64 or an empty image, and saves nothing", async () => {
    const s = await start();
    const one = (o: Record<string, unknown>) => ({ id: ID, contentType: "image/png", data: png.toString("base64"), ...o });
    for (const images of [[1, 2, 3, 4, 5].map(() => one({})), [one({ id: "../../etc/x" })], [one({ contentType: "image/svg+xml" })], [one({ data: "not base64!" })], [one({ data: "" })], "x"])
      expect(await s.post({ prompt: "p", model: "m", images })).toBe(400);
    expect(s.got).toHaveLength(0);
    expect(() => readdirSync(s.files)).toThrow();
  });
  it("Claude: the turn says where the images are and to open them with Read; nothing when there are none", () => {
    expect(imagesNote(["/data/files/f_x.png"])).toContain("/data/files/f_x.png. Open each with Read");
    expect(imagesNote(undefined)).toBe("");
  });
  it("Codex: each image is an -i argument, before a resumed session's id", () => {
    const a = codexArgs({ prompt: "p", model: CODEX_MODELS[0]!, modelAccess: { root: "http://127.0.0.1:7000/model", key: "k" }, images: ["/data/files/a.png", "/data/files/b.jpg"], sessionId: "01a243a6-2402-7d51-9178-452ab9d65e96" });
    const i = a.indexOf("-i");
    expect(a.slice(i, i + 4)).toEqual(["-i", "/data/files/a.png", "-i", "/data/files/b.jpg"]);
    expect(a.indexOf("resume")).toBeGreaterThan(i);
  });
});
