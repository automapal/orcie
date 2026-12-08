import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// D60/D69 (lead): a release is refused when the host live-browser check is red, and the check sends unhold first.
const root = join(__dirname, "..", "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

describe("release gate: the host live-browser check", () => {
  it("release-brew.sh runs browser-live-host.sh on the release commit and refuses on a red or missing pass line, before anything is published", () => {
    const rb = read("scripts/release-brew.sh");
    const run = rb.indexOf("bash tools/browser-live-host.sh ) > \"$work/live-host.log\"");
    const refuse = rb.indexOf('if [ "$live_rc" != 0 ] || ! grep -q "^browser-live (host) passed $sha" "$work/live-host.log"; then');
    expect(run).toBeGreaterThan(0);
    expect(run).toBeLessThan(rb.indexOf("\ngit worktree remove --force \"$work/check\"\n"));
    expect(refuse).toBeGreaterThan(run);
    expect(rb.slice(refuse, refuse + 300)).toMatch(/not releasing[\s\S]*exit 1/);
    expect(refuse).toBeLessThan(rb.indexOf("git worktree add -q --detach \"$work/src\""));
  });
  it("the host script and the Docker CI job send unhold before the photo check (D69)", () => {
    for (const p of ["tools/browser-live-host.sh", "tools/ci-docker/jobs.sh"]) {
      const s = read(p);
      const unhold = s.indexOf(`echo '{"cmd":"unhold"}' | docker exec -i "$name" node /app/src/ctl.mjs`);
      expect(unhold, p).toBeGreaterThan(0);
      expect(unhold, p).toBeLessThan(s.indexOf("packages/browser/test/paint-photo.mjs"));
    }
  });
});
