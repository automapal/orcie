import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, existsSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// watch-video runs inside the agent image (ffmpeg is installed there); these tests need ffmpeg on the machine that runs them.
const haveFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0 && spawnSync("ffprobe", ["-version"]).status === 0;
const script = resolve(import.meta.dirname, "../bin/watch-video");
const dir = mkdtempSync(join(tmpdir(), "watch-video-"));
const ff = (...a: string[]) => { const r = spawnSync("ffmpeg", ["-v", "error", "-y", ...a]); if (r.status !== 0) throw new Error(String(r.stderr)); };
const run = (args: string[], env: Record<string, string> = {}) => spawnSync(script, args, { encoding: "utf8", env: { PATH: process.env["PATH"] ?? "", ...env } });
const frames = (f: string) => readdirSync(`${f}.watch/frames`);

describe.skipIf(!haveFfmpeg)("watch-video", { timeout: 60_000 }, () => { // every case runs ffmpeg synchronously (fixed work: 8 s once under load, over the 5 s default)
  const withAudio = join(dir, "a.mp4");
  const silent = join(dir, "s.mp4");
  const long = join(dir, "long.mp4");
  it("makes one frame a second, in time order, and says the transcript is off without a speech model", () => {
    ff("-f", "lavfi", "-i", "testsrc=duration=6:size=320x240:rate=10", "-f", "lavfi", "-i", "sine=duration=6", "-shortest", withAudio);
    const r = run([withAudio], { WHISPER_MODEL_DIR: join(dir, "no-model") });
    expect(r.status).toBe(0);
    expect(frames(withAudio)).toEqual(["f001.jpg", "f002.jpg", "f003.jpg", "f004.jpg", "f005.jpg", "f006.jpg"]);
    expect(r.stdout).toContain("transcript: off (no speech model in this image)");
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
