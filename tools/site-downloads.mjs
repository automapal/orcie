#!/usr/bin/env node
// #643 (web): writes the download section of site/index.html from the latest GitHub release, with the buttons for each machine,
// the install.sh one-liner, and the sha256 of each file. The site's CSP allows no scripts, so the page can't fetch the release
// itself: this runs after a release (or by hand) and the cloud serves the result. Everything between the two markers is
// replaced, and nothing else in the page is touched. Author: [automapal-orcie-frontend]
//
//   node tools/site-downloads.mjs            # the latest release of automapal/orcie-releases, into site/index.html
//   node tools/site-downloads.mjs --check    # exits 1 if site/index.html isn't what the latest release would write
//   ... --release <file>                     # #845: the release from a file ({ release, sums }, as `latest` returns) instead
//                                            # of GitHub, for tools/release-site.sh's tests. [automapal-orcie-be-2]
//
// Asset names follow scripts/install.sh (#643 part 2): orcie-<version>-<darwin|linux>-<arm64|x64> for the single binaries,
// each with a .sha256 beside it. A machine whose binary isn't in the release gets no button, and the section points to the
// npm install instead. Owner #1172: the page shows only the Linux server install, so only the linux-* rows are drawn;
// MACHINES stays install.sh's full set. [automapal-orcie-frontend]
// #643 step 5: releases carry no orcie-<version>.tar.gz package any more, so the page has no package row. [automapal-orcie-be-4]
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const REPO = "automapal/orcie-releases";
// owner #1172: the site shows only the server install (D147: `sudo orcie setup` on Linux is the server setup).
export const INSTALL = "curl -fsSL https://orcie.automapal.com/releases/install.sh | sudo sh\nsudo orcie setup";
// owner 12-24: show the npm way too, for a desktop or a laptop (not the server service: sudo orcie upgrade needs the installer).
export const NPM = "npm install -g @automapal/orcie\norcie setup";
export const START = "<!-- downloads:start (written by tools/site-downloads.mjs; edit that, not this) -->";
export const END = "<!-- downloads:end -->";
// #186: the mirror line, as on /download and in INSTALL.md, for a server that can't reach GitHub. [automapal-orcie-frontend], ported from #975 by [automapal-orcie-fe-4]
export const MIRROR = "curl -fsSL https://orcie.automapal.com/releases/install.sh | sudo ORCIE_MIRROR=automapal sh";
// #186 (lead #578) [automapal-orcie-fe-4]: the words before it, as on /download (its heading, then its sentence).
export const MIRROR_LEAD = "Where GitHub can't be reached, the installer falls back to the Orcie mirror by itself. To use the mirror from the start:";
/** The machines, in the order the page shows them, with install.sh's platform-arch names. */
export const MACHINES = [
  { id: "darwin-arm64", label: "macOS, Apple silicon" },
  { id: "darwin-x64", label: "macOS, Intel" },
  { id: "linux-x64", label: "Linux, x86_64" },
  { id: "linux-arm64", label: "Linux, arm64" },
];

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const SHA = /^[0-9a-f]{64}$/;

/**
 * The files the page offers, from a GitHub release (`tag_name`, `assets[].name`, `assets[].browser_download_url`) and the
 * sha256 of each file, by name. A file whose sha256 is missing or isn't one is left out: the page never offers a file it
 * can't give a checksum for.
 */
export function filesOf(release, sums) {
  const version = /^v?(\d+\.\d+\.\d+)$/.exec(String(release?.tag_name ?? ""))?.[1];
  if (!version) throw new Error(`not a release tag: ${release?.tag_name}`);
  const byName = new Map((release.assets ?? []).map((a) => [a.name, a.browser_download_url]));
  const file = (name) => {
    const url = byName.get(name), sha256 = sums[name];
    return url && SHA.test(sha256 ?? "") && url.startsWith(`https://github.com/${REPO}/releases/download/`) ? { name, url, sha256 } : undefined;
  };
  return {
    version,
    binaries: MACHINES.map((m) => ({ ...m, file: file(`orcie-${version}-${m.id}`) })),
  };
}

/** The section's HTML, markers included. */
export function render(files) {
  const { version } = files;
  const row = (label, f, note) => f
    ? `        <li class="dl"><a class="btn dl-btn" href="${esc(f.url)}" download>${esc(label)}<span class="dl-name">${esc(f.name)}</span></a>` +
      `<span class="dl-sum"><span class="muted">sha256</span> <code>${f.sha256}</code></span></li>`
    : `        <li class="dl dl-none"><span class="dl-label">${esc(label)}</span><span class="dl-sum muted">${esc(note)}</span></li>`;
  return [
    START,
    `<section id="install">`,
    `  <div class="wrap">`,
    `    <div class="install">`,
    `      <h2>Install</h2>`,
    `      <p class="lead" style="margin: 0 auto 18px;">On a Linux server, two commands install Orcie as a system service. The installer checks the download against its sha256 first:</p>`,
    `      <pre tabindex="0" aria-label="Server install commands"><code>${esc(INSTALL)}</code></pre>`,
    `      <p class="lead" style="margin: 18px auto 18px;">Or on your own computer, with Node.js 22.13 or newer and Docker, install it with npm:</p>`,
    `      <pre tabindex="0" aria-label="npm install commands"><code>${esc(NPM)}</code></pre>`,
    `      <h3 id="downloads">Or download Orcie ${esc(version)}</h3>`,
    `      <ul class="downloads" aria-labelledby="downloads">`,
    ...files.binaries.filter((b) => b.id.startsWith("linux-")).map((b) => row(b.label, b.file, `No single binary in ${version}: install with npm above.`)),
    `      </ul>`,
    `      <p class="soon">Check a file with <code>sha256sum &lt;file&gt;</code>. ` +
      `<a href="https://github.com/${REPO}/releases/tag/v${esc(version)}">All files in ${esc(version)}</a> · <a href="/download">Install details</a></p>`,
    `      <p class="soon">${esc(MIRROR_LEAD)}</p>`,
    `      <pre tabindex="0" aria-label="Mirror install command"><code>${esc(MIRROR)}</code></pre>`,
    `    </div>`,
    `  </div>`,
    `</section>`,
    END,
  ].join("\n");
}

/** `html` with the section between the markers replaced by `block`. */
export function splice(html, block) {
  const a = html.indexOf(START), b = html.indexOf(END);
  if (a < 0 || b < a || html.indexOf(START, a + 1) >= 0) throw new Error("site/index.html needs exactly one downloads:start and downloads:end marker");
  return html.slice(0, a) + block + html.slice(b + END.length);
}

/** The latest release and the sha256 beside each of its files, from GitHub. */
export async function latest(get = fetch) {
  const json = async (url) => {
    const r = await get(url, { headers: { accept: "application/vnd.github+json", "user-agent": "orcie-site-downloads" } });
    if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
    return r.json();
  };
  const release = await json(`https://api.github.com/repos/${REPO}/releases/latest`);
  const sums = {};
  for (const a of release.assets ?? []) {
    if (!a.name.endsWith(".sha256")) continue;
    const r = await get(a.browser_download_url, { headers: { "user-agent": "orcie-site-downloads" } });
    if (r.ok) sums[a.name.slice(0, -".sha256".length)] = (await r.text()).trim().split(/\s+/)[0];
  }
  return { release, sums };
}

// Run as a script, also from a path through a symlink (macOS TMPDIR is /var/folders, a link to /private/var/folders, and
// import.meta.url is the resolved path): comparing the raw argv path skipped the whole run with exit 0. [automapal-commander]
if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  const page = new URL("../site/index.html", import.meta.url);
  const from = process.argv.indexOf("--release");
  const { release, sums } = from > 0 ? JSON.parse(readFileSync(process.argv[from + 1], "utf8")) : await latest();
  const files = filesOf(release, sums);
  const before = readFileSync(page, "utf8"), after = splice(before, render(files));
  if (process.argv.includes("--check")) {
    if (before !== after) { console.error(`site/index.html isn't up to date with ${files.version}: run node tools/site-downloads.mjs`); process.exit(1); }
    console.log(`site/index.html matches ${files.version}`);
  } else {
    writeFileSync(page, after);
    const have = files.binaries.filter((b) => b.file).map((b) => b.id);
    console.log(`site/index.html: orcie ${files.version}, binaries: ${have.join(" ") || "none"}`);
  }
}
