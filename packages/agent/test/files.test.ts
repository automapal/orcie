// D63: the agent's side of fetch_file and share_file. QA's cases: a linked folder in the middle of the path, a files/ folder
// swapped for a link, a link where the file goes, and a shared path that leads out of the agent's storage.
import { once } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { toolAllowed, withDecide, type TurnFn } from "../src/claude.js";
import { diskName, openShared, writeFetched } from "../src/files.js";
import { createAgentService } from "../src/service.js";

const ID = "f_abcdefghijklmnopqrstuv";
const TOKEN = "t".repeat(32);
let dir = "";
let server: ReturnType<typeof createAgentService> | undefined;
// realpath: on macOS tmpdir() is behind the /var -> /private/var symlink, which the files folder check refuses (rightly).
const fresh = () => { dir = realpathSync(mkdtempSync(join(tmpdir(), "orcie-files-"))); return dir; };
afterEach(() => { server?.close(); server = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });
const read = async (s: NodeJS.ReadableStream) => { const p: Buffer[] = []; for await (const c of s as AsyncIterable<Buffer>) p.push(c); return Buffer.concat(p); };

describe("fetch_file writes into the real files folder only", () => {
  it("writes <id>-<clean name>, mode 600; the sender's name never becomes a path", () => {
    const root = fresh();
    const p = writeFetched(join(root, "files"), ID, "../../etc/pass wd;rm.txt", Buffer.from("hello"));
    expect(p).toBe(join(root, "files", `${ID}-pass wd_rm.txt`));
    expect(readFileSync(p, "utf8")).toBe("hello");
    expect(statSync(p).mode & 0o777).toBe(0o600);
    expect(diskName(".hidden")).toBe("hidden");
    expect(diskName("")).toBe("file");
  });
  it("fetching the same file again replaces it", () => {
    const root = fresh();
    writeFetched(join(root, "files"), ID, "a.txt", Buffer.from("one"));
    expect(readFileSync(writeFetched(join(root, "files"), ID, "a.txt", Buffer.from("two")), "utf8")).toBe("two");
  });
  it("refuses a files/ folder swapped for a link", () => {
    const root = fresh();
    mkdirSync(join(root, "elsewhere"));
    symlinkSync(join(root, "elsewhere"), join(root, "files"));
    expect(() => writeFetched(join(root, "files"), ID, "a.txt", Buffer.from("x"))).toThrow(/not a plain folder/);
  });
  it("refuses a link in the middle of the path", () => {
    const root = fresh();
    mkdirSync(join(root, "real", "files"), { recursive: true });
    symlinkSync(join(root, "real"), join(root, "mid"));
    expect(() => writeFetched(join(root, "mid", "files"), ID, "a.txt", Buffer.from("x"))).toThrow(/not a plain folder/);
  });
  it("refuses a link planted where the file goes, and leaves its target alone", () => {
    const root = fresh();
    mkdirSync(join(root, "files"));
    writeFileSync(join(root, "victim"), "keep");
    symlinkSync(join(root, "victim"), join(root, "files", `${ID}-a.txt`));
    expect(() => writeFetched(join(root, "files"), ID, "a.txt", Buffer.from("x"))).toThrow();
    expect(readFileSync(join(root, "victim"), "utf8")).toBe("keep");
  });
});

describe("share_file reads only regular files inside the agent's storage", () => {
  it("serves a file inside, by relative or absolute path", async () => {
    const root = fresh();
    writeFileSync(join(root, "report.txt"), "data");
    expect((await read(openShared(root, "report.txt", 100).stream)).toString()).toBe("data");
    const f = openShared(root, join(root, "report.txt"), 100);
    expect(f.name).toBe("report.txt"); expect(f.size).toBe(4); await read(f.stream);
  });
  it("refuses a path out of the storage, a link out of it, a folder and a file over the limit", () => {
    const root = fresh();
    mkdirSync(join(root, "data"));
    writeFileSync(join(root, "outside.txt"), "secret");
    symlinkSync(join(root, "outside.txt"), join(root, "data", "link.txt"));
    writeFileSync(join(root, "data", "big.bin"), Buffer.alloc(200));
    const data = join(root, "data");
    expect(() => openShared(data, "../outside.txt", 100)).toThrow(/own storage/);
    expect(() => openShared(data, "/etc/hostname", 100)).toThrow();
    expect(() => openShared(data, "link.txt", 100)).toThrow(/own storage/);
    expect(() => openShared(data, ".", 100)).toThrow();
    expect(() => openShared(data, "big.bin", 100)).toThrow(/25 MB/);
    expect(() => openShared(data, "missing.txt", 100)).toThrow(/no such file/);
  });
});

describe("the service's file routes need the agent token", () => {
  it("PUT /files/in writes the file; GET /files/out serves one with its name; both 401 without the token", async () => {
    const root = fresh();
    const runner: TurnFn = async function* () { yield { type: "text", text: "ok" }; };
    server = createAgentService({ token: TOKEN, filesDir: join(root, "files"), storageRoot: root, runner: withDecide(runner, toolAllowed) });
    server.listen(0, "127.0.0.1"); await once(server, "listening");
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const auth = { Authorization: `Bearer ${TOKEN}` };
    expect((await fetch(`${url}/files/in/${ID}?name=a.txt`, { method: "PUT", body: "x" })).status).toBe(401);
    const r = await fetch(`${url}/files/in/${ID}?name=a.txt`, { method: "PUT", headers: auth, body: "hello" });
    expect(r.status).toBe(200);
    const { path } = (await r.json()) as { path: string };
    expect(readFileSync(path, "utf8")).toBe("hello");
    expect((await fetch(`${url}/files/out?path=${encodeURIComponent(path)}`)).status).toBe(401);
    const o = await fetch(`${url}/files/out?path=${encodeURIComponent(path)}`, { headers: auth });
    expect(o.status).toBe(200);
    expect(decodeURIComponent(o.headers.get("x-orcie-file-name")!)).toBe(`${ID}-a.txt`);
    expect(await o.text()).toBe("hello");
    // A file that exists outside the agent's storage (/etc/hostname is missing on macOS, which made this a 404).
    // Removed in a finally: afterEach only knows `dir` (lead #428 [automapal-orcie-be-4]).
    const outsideDir = realpathSync(mkdtempSync(join(tmpdir(), "orcie-outside-")));
    try {
      const outside = join(outsideDir, "secret.txt");
      writeFileSync(outside, "not yours");
      const no = await fetch(`${url}/files/out?path=${encodeURIComponent(outside)}`, { headers: auth });
      expect(no.status).toBe(403);
    } finally {
      rmSync(outsideDir, { recursive: true, force: true });
    }
  });
  it("never hands out a file holding the agent token (QA on D63); turn tokens and model keys are checked the same way", async () => {
    const root = fresh();
    const runner: TurnFn = async function* () { yield { type: "text", text: "ok" }; };
    server = createAgentService({ token: TOKEN, filesDir: join(root, "files"), storageRoot: root, runner: withDecide(runner, toolAllowed) });
    server.listen(0, "127.0.0.1"); await once(server, "listening");
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    writeFileSync(join(root, "env.txt"), `AGENT_TOKEN=${TOKEN}\n`);
    const r = await fetch(`${url}/files/out?path=${encodeURIComponent(join(root, "env.txt"))}`, { headers: { Authorization: `Bearer ${TOKEN}` } });
    expect(r.status).toBe(403);
    expect(await r.text()).not.toContain(TOKEN);
  });
});

// QA on D63 (cea4ef5): the per-turn secrets an agent can read while its turn runs (the tool token, the hook token and the
// model key) are refused too. Each case fails if its key list is dropped from the service check.
describe("share_file and a live turn's own tokens (QA)", () => {
  it("refuses a file holding the turn's tool token, hook token or model key while the turn runs", async () => {
    const root = fresh();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let seen: { tool?: string; hook?: string; model?: string } | undefined;
    const started = new Promise<void>((ready) => {
      const runner: TurnFn = async function* (input) {
        seen = { tool: input.tools?.token, hook: input.hook?.token, model: input.modelAccess?.key };
        ready();
        await gate;
        yield { type: "text", text: "ok" };
      };
      server = createAgentService({ token: TOKEN, filesDir: join(root, "files"), storageRoot: root, toolUrl: "http://127.0.0.1:1/tools", port: 1, runner: withDecide(runner, toolAllowed) });
    });
    server!.listen(0, "127.0.0.1"); await once(server!, "listening");
    const url = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
    const turn = fetch(`${url}/turn`, { method: "POST", headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" }, body: JSON.stringify({ prompt: "p", model: "m" }) }).then((r) => r.text());
    await started;
    const { tool, hook, model } = seen!;
    for (const [name, secret] of [["tool token", tool], ["hook token", hook], ["model key", model]] as const) {
      expect(secret, `${name} is given to the turn`).toMatch(/.{16,}/);
      const f = join(root, `${name.replace(" ", "-")}.txt`);
      writeFileSync(f, `before\n${secret!}\nafter\n`);
      const r = await fetch(`${url}/files/out?path=${encodeURIComponent(f)}`, { headers: { Authorization: `Bearer ${TOKEN}` } });
      expect(r.status, `a file holding the ${name} is refused`).toBe(403);
      expect(await r.text()).not.toContain(secret!);
    }
    // An ordinary file is still shared during the turn.
    writeFileSync(join(root, "plain.txt"), "quarterly numbers\n");
    const ok = await fetch(`${url}/files/out?path=${encodeURIComponent(join(root, "plain.txt"))}`, { headers: { Authorization: `Bearer ${TOKEN}` } });
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("quarterly numbers\n");
    release(); await turn;
  });
});
