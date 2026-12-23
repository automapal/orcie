import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, existsSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

// watch-video runs inside the agent image (ffmpeg is installed there); these tests need ffmpeg on the machine that runs them.
const haveFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0; // the image ships ffmpeg only (no ffprobe)
const script = resolve(import.meta.dirname, "../bin/watch-video");
const dir = mkdtempSync(join(tmpdir(), "watch-video-"));
// One encoder thread: x264 starts about 1.5 per CPU, and under the dev container's pid cap (which counts threads) that failed with
// "pthread_create() failed: Resource temporarily unavailable" (c4-r2) [automapal-orcie-be-2].
const ff = (...a: string[]) => { const r = spawnSync("ffmpeg", ["-v", "error", "-y", ...a.slice(0, -1), "-threads", "1", ...a.slice(-1)]); if (r.status !== 0) throw new Error(String(r.stderr)); };
const run = (args: string[], env: Record<string, string> = {}) => spawnSync(script, args, { encoding: "utf8", env: { PATH: process.env["PATH"] ?? "", ...env } });
const frames = (f: string) => readdirSync(`${f}.watch/frames`);

describe.skipIf(!haveFfmpeg)("watch-video", { timeout: 60_000 }, () => { // every case runs ffmpeg synchronously (fixed work: 8 s once under load, over the 5 s default)
  const withAudio = join(dir, "a.mp4");
  const silent = join(dir, "s.mp4");
  const long = join(dir, "long.mp4");
  it("makes one frame a second, in time order, and says the transcript is off without a speech model", () => {
    ff("-f", "lavfi", "-i", "testsrc=duration=6:size=320x240:rate=10", "-f", "lavfi", "-i", "sine=duration=6", "-shortest", withAudio);
    // No whisper-cli at all, whatever the machine has installed (a dev box may have the real one) [automapal-orcie-be-2].
    const r = run([withAudio], { WHISPER_MODEL_DIR: join(dir, "no-model"), WATCH_VIDEO_WHISPER: join(dir, "no-whisper-cli") });
    expect(r.status).toBe(0);
    expect(frames(withAudio)).toEqual(["f001.jpg", "f002.jpg", "f003.jpg", "f004.jpg", "f005.jpg", "f006.jpg"]);
    expect(r.stdout).toContain("transcript: off (no speech-to-text in this image)");
    expect(existsSync(`${withAudio}.watch/audio.wav`)).toBe(true);
  });
  it("never takes more than 24 frames or 1 a second, however much is asked, and covers the whole clip", () => {
    ff("-f", "lavfi", "-i", "testsrc=duration=120:size=160x120:rate=1", long);
    const r = run([long, "--fps", "30", "--max", "500", "--no-audio"]);
    expect(r.status).toBe(0);
    expect(frames(long).length).toBe(24);
    expect(r.stdout).toContain("about 1 every 5.0 s");
    expect(r.stdout).toContain("transcript: off (--no-audio)");
  });
  it("says so when there is no audio track", () => {
    ff("-f", "lavfi", "-i", "testsrc=duration=3:size=160x120:rate=10", silent);
    const r = run([silent]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("transcript: none (the video has no audio track)");
  });
  it("fails clearly on a file ffmpeg cannot read", () => {
    const bad = join(dir, "bad.mp4");
    writeFileSync(bad, "not a video");
    const r = run([bad]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("ffmpeg cannot read");
    expect(readFileSync(`${bad}.watch/ffmpeg.log`, "utf8").length).toBeGreaterThan(0);
  });
  it("refuses a file over the size limit and a missing file, and rejects bad numbers", () => {
    expect(run([silent], { WATCH_VIDEO_MAX_BYTES: "10" }).stderr).toContain("the limit is 10");
    expect(run([join(dir, "nope.mp4")]).stderr).toContain("no such file");
    expect(run([silent, "--max", "x"]).status).toBe(1);
    expect(run([silent, "--fps", "-1"]).status).toBe(1);
    expect(run([]).stderr).toContain("usage");
  });
});

// #196 (automapal-orcie-be-4): the transcript, with whisper.cpp's whisper-cli and a speech model fetched once into the agent's
// storage. A fake whisper-cli and a fake model with its own pins stand in for the real ones (dev-tools-check.sh runs the real
// binary in the image); a local server stands in for the model's mirror.
describe.skipIf(!haveFfmpeg)("watch-video transcript", { timeout: 60_000 }, () => {
  const t = mkdtempSync(join(tmpdir(), "watch-video-tr-"));
  const clip = join(t, "talk.mp4");
  const home = join(t, "home");
  const model = randomBytes(4096);
  const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
  let served: Buffer | undefined = model;
  let downloads = 0;
  let srv: Server;
  let base = "";
  const cached = join(home, ".cache/orcie-whisper/ggml-test.bin");
  const pins = join(t, "versions.env"), baseFile = join(t, "whisper-base"), whisper = join(t, "whisper-cli"), used = join(t, "whisper.used");
  beforeAll(async () => {
    ff("-f", "lavfi", "-i", "testsrc=duration=3:size=160x120:rate=10", "-f", "lavfi", "-i", "sine=duration=3", "-shortest", clip);
    writeFileSync(pins, `WHISPER_MODEL_FILE=ggml-test.bin\nWHISPER_MODEL_SIZE=${model.length}\nWHISPER_MODEL_SHA256=${sha(model)}\n`);
    // The fake records the model it was given and the model's hash at that moment, then prints two segments as whisper-cli does.
    writeFileSync(whisper, `#!/bin/sh\nwhile [ $# -gt 0 ]; do [ "$1" = -m ] && m="$2"; shift; done\nprintf '%s %s\\n' "$m" "$(sha256sum "$m" 2>/dev/null | cut -d' ' -f1 || shasum -a 256 "$m" | cut -d' ' -f1)" >> "${used}"\necho "[00:00:00.000 --> 00:00:01.500]   Hello there. "\necho "[00:00:01.500 --> 00:00:03.000]   你好。"\n`);
    chmodSync(whisper, 0o755);
    srv = createServer((req, res) => { if (req.url === "/m/ggml-test.bin" && served) { downloads++; res.end(served); } else { res.statusCode = 404; res.end(); } });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/m`;
    writeFileSync(baseFile, `WHISPER_BASE=${base}\n`);
  });
  afterAll(() => { srv.close(); rmSync(t, { recursive: true, force: true }); });
  beforeEach(() => { served = model; downloads = 0; rmSync(used, { force: true }); });
  // Not spawnSync: the model server runs in this process.
  const go = (env: Record<string, string> = {}) => new Promise<{ status: number | null; stdout: string; stderr: string }>((done) => {
    const c = spawn(script, [clip], { env: { PATH: process.env["PATH"] ?? "", HOME: home, WATCH_VIDEO_PINS: pins, WATCH_VIDEO_BASE_FILE: baseFile, WATCH_VIDEO_WHISPER: whisper, ...env } });
    let stdout = "", stderr = "";
    c.stdout.on("data", (d) => (stdout += d)); c.stderr.on("data", (d) => (stderr += d));
    c.on("close", (status) => done({ status, stdout, stderr }));
  });
  const uses = () => existsSync(used) ? readFileSync(used, "utf8").trim().split("\n") : [];

  it("downloads the model once from the mirror, checks it, and writes a timed transcript; the next run uses the cached copy", async () => {
    rmSync(home, { recursive: true, force: true });
    const r = await go();
    expect(r.stdout).toContain(`transcript: ${clip}.watch/transcript.txt`);
    expect(readFileSync(`${clip}.watch/transcript.txt`, "utf8")).toBe("[00:00:00] Hello there.\n[00:00:01] 你好。\n");
    expect(r.stderr).toContain("downloading the speech model");
    expect(downloads).toBe(1);
    expect(readFileSync(cached).equals(model)).toBe(true);
    expect(uses()).toEqual([`${cached} ${sha(model)}`]);
    served = undefined; downloads = 0; // the mirror is gone: the cached copy is enough
    const again = await go();
    expect(again.stdout).toContain("transcript: ");
    expect(again.stderr).not.toContain("downloading");
    expect(downloads).toBe(0);
  });
  it("checks the cached model every time: one changed byte (same size) is fetched again before whisper runs", async () => {
    await go();
    const bad = Buffer.from(model); bad[100] = bad[100]! ^ 0xff;
    writeFileSync(cached, bad);
    rmSync(used, { force: true }); downloads = 0;
    const r = await go();
    expect(downloads).toBe(1);
    expect(r.stdout).toContain("transcript: ");
    expect(uses()).toEqual([`${cached} ${sha(model)}`]);
  });
  it("a changed cached model with no way to fetch it again is never given to whisper", async () => {
    await go();
    const bad = Buffer.from(model); bad[0] = bad[0]! ^ 0xff;
    writeFileSync(cached, bad);
    rmSync(used, { force: true }); served = undefined;
    const r = await go();
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("transcript: off (the speech model could not be downloaded");
    expect(r.stdout).toContain("audio kept at");
    expect(uses()).toEqual([]);
  });
  it("a download that doesn't match the pin is thrown away, not cached and not used", async () => {
    rmSync(home, { recursive: true, force: true });
    served = randomBytes(model.length);
    const r = await go();
    expect(r.stdout).toContain("transcript: off (the downloaded speech model doesn't match its pin, so it isn't used)");
    expect(existsSync(cached)).toBe(false);
    expect(readdirSync(join(home, ".cache/orcie-whisper"))).toEqual([]);
    expect(uses()).toEqual([]);
  });
  it("without whisper-cli or the pins, says the image has no speech-to-text and downloads nothing", async () => {
    expect((await go({ WATCH_VIDEO_WHISPER: join(t, "none") })).stdout).toContain("transcript: off (no speech-to-text in this image)");
    expect((await go({ WATCH_VIDEO_PINS: join(t, "none") })).stdout).toContain("transcript: off (no speech-to-text in this image)");
    expect(downloads).toBe(0);
  });
  it("a base file with anything but a plain http(s) address falls back to the default address, so the mirror can't inject a command", async () => {
    mkdirSync(join(t, "b"), { recursive: true });
    writeFileSync(join(t, "b", "whisper-base"), `WHISPER_BASE=${base}/$(touch ${t}/pwned)\n`);
    rmSync(home, { recursive: true, force: true });
    await go({ WATCH_VIDEO_BASE_FILE: join(t, "b", "whisper-base"), https_proxy: "http://127.0.0.1:9", HTTPS_PROXY: "http://127.0.0.1:9" });
    expect(downloads).toBe(0);
    expect(existsSync(join(t, "pwned"))).toBe(false);
  });
});
