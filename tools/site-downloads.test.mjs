// #643 (web): tools/site-downloads.mjs. Run with: node --test tools/site-downloads.test.mjs  [automapal-orcie-frontend]
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { END, INSTALL, MAC, MACHINES, NPM, START, filesOf, latest, render, splice } from "./site-downloads.mjs";

const REL = "https://github.com/automapal/orcie-releases/releases/download/v1.2.3/";
const sum = (c) => c.repeat(64);
const release = (names) => ({ tag_name: "v1.2.3", assets: names.flatMap((n) => [n, `${n}.sha256`]).map((name) => ({ name, browser_download_url: REL + name })) });
const ALL = MACHINES.map((m) => `orcie-1.2.3-${m.id}`);
const SUMS = Object.fromEntries(ALL.map((n, i) => [n, sum("abcdef0123"[i])]));

test("the binary names are the ones scripts/install.sh downloads", () => {
  const sh = readFileSync(new URL("../scripts/install.sh", import.meta.url), "utf8");
  assert.match(sh, /bname="orcie-\$VERSION-\$plat-\$narch"/);
  assert.match(sh, /Darwin\) plat=darwin/); // owner #3241: the Mac line sends Macs to install.sh
  for (const m of MACHINES) {
    const [plat, arch] = m.id.split("-");
    assert.match(sh, new RegExp(`\\b${plat}\\b`)); assert.match(sh, new RegExp(`\\b${arch}\\b`));
  }
  assert.deepEqual(MACHINES.map((m) => m.id), ["darwin-arm64", "darwin-x64", "linux-x64", "linux-arm64"]);
});

test("a full release: a button and a sha256 for each machine, Macs first, and no Windows (owner #3241)", () => {
  const html = render(filesOf(release(ALL), SUMS));
  for (const n of ALL) {
    assert.ok(html.includes(`href="${REL}${n}" download`), n);
    assert.ok(html.includes(`<code>${SUMS[n]}</code>`), `${n} sha256`);
  }
  assert.equal((html.match(/class="btn dl-btn"/g) ?? []).length, 4);
  const at = MACHINES.map((m) => html.indexOf(`>${m.label}<span`));
  assert.ok(at.every((i, k) => i > 0 && (k === 0 || i > at[k - 1])), "the MACHINES order");
  assert.doesNotMatch(html, /Windows|win32|\.exe\b/);
  assert.ok(html.includes(`<code>${MAC}</code>`)); // owner #3241: how to run the Mac binary
  assert.equal(MAC, "curl -fsSL https://orcie.automapal.com/releases/install.sh | sh\norcie setup");
  assert.ok(html.includes(`<code>${INSTALL}</code>`));
  assert.equal(INSTALL, "curl -fsSL https://orcie.automapal.com/releases/install.sh | sudo sh\nsudo orcie setup");
  assert.ok(html.includes(`<code>${NPM}</code>`)); // owner 12-24: the npm way is on the page too
  assert.equal(NPM, "npm install -g @automapal/orcie\norcie setup");
  assert.ok(html.startsWith(START) && html.endsWith(END));
  assert.doesNotMatch(html, /tar\.gz|[Pp]ackage/); // #643 step 5: no package row [automapal-orcie-be-4]
  assert.doesNotMatch(html, /<script|\son[a-z]+=|javascript:/i);
  assert.doesNotMatch(html, /No single binary/);
});

test("a release without binaries: no buttons, each row points to npm, the one-liner still there", () => {
  const html = render(filesOf(release([]), SUMS));
  assert.equal((html.match(/class="btn dl-btn"/g) ?? []).length, 0);
  assert.equal((html.match(/No single binary in 1\.2\.3: install with npm above\./g) ?? []).length, 4);
  for (const m of MACHINES) assert.ok(html.includes(m.label), m.label);
  assert.ok(html.includes(`<code>${INSTALL}</code>`));
  assert.doesNotMatch(html, /[Pp]ackage/);
});

test("a release that still has a package (before #643 step 5) gets no package row", () => {
  const html = render(filesOf(release(["orcie-1.2.3.tar.gz", ...ALL]), { ...SUMS, "orcie-1.2.3.tar.gz": sum("9") }));
  assert.doesNotMatch(html, /tar\.gz|[Pp]ackage/);
  assert.equal((html.match(/class="btn dl-btn"/g) ?? []).length, 4);
});

test("a file without a valid sha256, or not on the release repo, is never offered", () => {
  const bad = { ...SUMS, "orcie-1.2.3-darwin-arm64": "nope", "orcie-1.2.3-linux-x64": undefined };
  const r = release(ALL);
  r.assets.find((a) => a.name === "orcie-1.2.3-darwin-x64").browser_download_url = "https://evil.example/x";
  const f = filesOf(r, bad);
  assert.deepEqual(f.binaries.filter((b) => b.file).map((b) => b.id), ["linux-arm64"]);
  assert.throws(() => filesOf({ tag_name: "nightly", assets: [] }, {}), /not a release tag/);
});

test("labels and URLs are escaped", () => {
  const r = release(ALL);
  r.assets.find((a) => a.name === "orcie-1.2.3-linux-x64").browser_download_url = `${REL}orcie-1.2.3-linux-x64?a="><b>`;
  const html = render(filesOf(r, SUMS));
  assert.ok(html.includes("?a=&quot;&gt;&lt;b&gt;"));
  assert.doesNotMatch(html, /"><b>/);
});

test("splice replaces only the marked section, and needs exactly one", () => {
  const page = `<p>before</p>\n${START}\nold\n${END}\n<p>after</p>`;
  assert.equal(splice(page, `${START}new${END}`), `<p>before</p>\n${START}new${END}\n<p>after</p>`);
  assert.throws(() => splice("<p>no markers</p>", "x"), /exactly one/);
  assert.throws(() => splice(`${START}${END}${START}${END}`, "x"), /exactly one/);
});

test("latest() reads the release and each .sha256 beside its file", async () => {
  const seen = [];
  const get = async (url) => {
    seen.push(url);
    if (url.endsWith("/releases/latest")) return { ok: true, json: async () => release(["orcie-1.2.3.tar.gz"]) };
    return { ok: true, text: async () => `${sum("9")}  orcie-1.2.3.tar.gz\n` };
  };
  const { sums } = await latest(get);
  assert.deepEqual(sums, { "orcie-1.2.3.tar.gz": sum("9") });
  assert.deepEqual(seen, ["https://api.github.com/repos/automapal/orcie-releases/releases/latest", `${REL}orcie-1.2.3.tar.gz.sha256`]);
});

test("site/index.html carries one generated section", () => {
  const page = readFileSync(new URL("../site/index.html", import.meta.url), "utf8");
  const a = page.indexOf(START), b = page.indexOf(END);
  assert.ok(a > 0 && b > a && page.indexOf(START, a + 1) < 0);
  assert.match(page.slice(a, b), /<code>[0-9a-f]{64}<\/code>/);
});
