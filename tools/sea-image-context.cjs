// #643 [automapal-orcie-be-4]: the image build context the single binary carries. A binary install has no checkout, so
// `docker build -f packages/agent/Dockerfile .` had no packages/ to build from (commander's #1128 run). tools/build-sea.sh adds
// these files as assets (image/<path>, and image-index.json); tools/sea-launcher.cjs writes them to a cache folder once and
// names it in ORCIE_IMAGE_CONTEXT, where `orcie setup` and the server's provider setup build. The files are what the
// Dockerfiles COPY from the context (not --from a stage), read from the Dockerfiles themselves, less what .dockerignore leaves
// out, so a COPY added to a Dockerfile is carried without a list to keep.
"use strict";

/** The Dockerfiles Orcie builds (packages/server/src/cli/ops.ts, provider-image-builder.ts). */
const DOCKERFILES = [
  "packages/agent/Dockerfile",
  "packages/agent/Dockerfile.codex",
  "packages/agent/Dockerfile.gemini",
  "packages/browser/Dockerfile",
  "packages/connectors/Dockerfile",
];

/** The context paths a Dockerfile's COPY lines read (not those --from a stage), in order, once each. */
function copySources(text) {
  const out = [];
  for (const raw of text.replace(/\\\r?\n/g, " ").split(/\r?\n/)) {
    const words = raw.trim().split(/\s+/);
    if (!/^(COPY|ADD)$/i.test(words[0] ?? "")) continue;
    const args = words.slice(1);
    if (args.some((w) => /^--from=/i.test(w))) continue;
    const plain = args.filter((w) => !w.startsWith("--"));
    if (plain[0]?.startsWith("[")) throw new Error(`a COPY in JSON form isn't read here: ${raw.trim()}`);
    for (const s of plain.slice(0, -1)) {
      if (/[*?[]/.test(s) || /^[a-z]+:\/\//i.test(s)) throw new Error(`a COPY source with a pattern or URL isn't read here: ${s}`);
      const p = s.replace(/^\.\//, "").replace(/\/+$/, "");
      if (!out.includes(p)) out.push(p);
    }
  }
  return out;
}

/** .dockerignore as a test of a relative path: `**\/name` leaves out that name anywhere, `name` that top-level path. */
function ignoredBy(text) {
  const anywhere = [];
  const top = [];
  for (const l of text.split(/\r?\n/).map((x) => x.trim()).filter((x) => x && !x.startsWith("#"))) {
    if (/^\*\*\/[^*?[/]+$/.test(l)) anywhere.push(l.slice(3));
    else if (/^[^*?[!]+$/.test(l)) top.push(l.replace(/\/+$/, ""));
    else throw new Error(`a .dockerignore line isn't read here: ${l}`);
  }
  return (rel) => rel.split("/").some((n) => anywhere.includes(n)) || top.some((t) => rel === t || rel.startsWith(`${t}/`));
}

/**
 * The context's files under root, sorted: the Dockerfiles, .dockerignore and what they COPY. `exec`: those with an exec bit,
 * which a COPY keeps (packages/agent/bin/watch-video runs as it is copied). Throws on a COPY source that isn't there.
 * @returns {{ files: string[], exec: string[] }}
 */
function imageContextFiles(root) {
  const fs = require("node:fs");
  const path = require("node:path");
  const ignored = ignoredBy(fs.existsSync(path.join(root, ".dockerignore")) ? fs.readFileSync(path.join(root, ".dockerignore"), "utf8") : "");
  const files = new Set([...DOCKERFILES, ...(fs.existsSync(path.join(root, ".dockerignore")) ? [".dockerignore"] : [])]);
  const add = (rel) => {
    if (ignored(rel)) return;
    const st = fs.statSync(path.join(root, rel));
    if (st.isDirectory()) for (const n of fs.readdirSync(path.join(root, rel))) add(`${rel}/${n}`);
    else if (st.isFile()) files.add(rel);
  };
  for (const f of DOCKERFILES) {
    for (const s of copySources(fs.readFileSync(path.join(root, f), "utf8"))) {
      if (!fs.existsSync(path.join(root, s))) throw new Error(`${f} copies ${s}, which isn't there`);
      add(s);
    }
  }
  const sorted = [...files].sort();
  for (const f of sorted) if (/[\t\n]/.test(f)) throw new Error(`bad name ${f}`);
  return { files: sorted, exec: sorted.filter((f) => (fs.statSync(path.join(root, f)).mode & 0o111) !== 0) };
}

module.exports = { DOCKERFILES, copySources, ignoredBy, imageContextFiles };
