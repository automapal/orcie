// `orcie plugin keygen | pack | publish` (#1538, docs/design/plugin-store.md §4.1, §4.2). It lives in the SDK, next to the
// packer and the checks it runs; the server's `orcie plugin` calls runPluginCli. It never uploads anything: publish writes
// the `.sig` (and `author.json` the first time) into an orcie-plugins checkout, and the store's CI rebuilds the package from the
// reviewed source (§4.3). [automapal-orcie-be-2]
import { createPrivateKey, generateKeyPairSync, type KeyObject } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { packPlugin } from "./pack.js";
import { checkPackage } from "./package.js";
import { ed25519PublicKey, ed25519Raw, encodeSignatureFile, signPackage } from "./signature.js";

/** The author key, relative to the home folder. One key per author, for all their plugins. */
export const AUTHOR_KEY_FILE = join(".config", "orcie", "plugin-author.key");

export interface PluginCliIo {
  readonly home: string;
  readonly cwd: string;
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
  /** Runs a command with the terminal attached. `status: null` means it couldn't start (not installed). */
  readonly run: (cmd: string, args: readonly string[], cwd: string) => { readonly status: number | null };
}

export const PLUGIN_CLI_USAGE = [
  "Usage: orcie plugin keygen [--key <file>]",
  "       orcie plugin pack <dir> [--out <file>]",
  "       orcie plugin publish <dir> [--key <file>] [--no-pr]",
].join("\n");

interface Refusal { readonly code: string; readonly detail: string }
type Triple = readonly [number, number, number];
const RELEASE = /^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$/;
const triple = (v: string): Triple | undefined => {
  const m = RELEASE.exec(v);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
};
const cmp = (a: Triple, b: Triple): number => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/**
 * §4.2: whether `version` may be published after `published`. It must be a plain `X.Y.Z` (no prerelease or build tag), not
 * published yet, and above every published version of its major; a new major must be above every published version.
 */
export function versionRule(version: string, published: readonly string[]): Refusal | undefined {
  const v = triple(version);
  if (!v) return { code: "version_invalid", detail: `version "${version}" must be a plain X.Y.Z, with no prerelease or build tag` };
  const all = published.map(triple).filter((t): t is Triple => t !== undefined);
  if (all.some((p) => cmp(p, v) === 0)) return { code: "version_exists", detail: `${version} is already published` };
  const sameMajor = all.filter((p) => p[0] === v[0]);
  const above = (sameMajor.length > 0 ? sameMajor : all).filter((p) => cmp(p, v) > 0);
  if (above.length > 0) {
    const top = above.sort(cmp).at(-1)!.join(".");
    return {
      code: "version_backwards",
      detail: sameMajor.length > 0 ? `${version} is below ${top}, already published in that major` : `a new major must be above every published version, and ${top} is published`,
    };
  }
  return undefined;
}

export type PublishedState = { readonly ok: true; readonly versions: readonly string[]; readonly authorKey?: string } | ({ readonly ok: false } & Refusal);

/** What the checkout already has for a plugin folder: the versions in `releases/<version>.sig` and the key in `author.json`. */
export function publishedState(dir: string): PublishedState {
  const rel = join(dir, "releases");
  const versions = existsSync(rel)
    ? readdirSync(rel).filter((f) => f.endsWith(".sig")).map((f) => f.slice(0, -4)).filter((v) => triple(v) !== undefined).sort((a, b) => cmp(triple(a)!, triple(b)!))
    : [];
  const af = join(dir, "author.json");
  if (!existsSync(af)) {
    if (versions.length > 0) return { ok: false, code: "author_json_missing", detail: "releases/ has versions but there is no author.json with the author key" };
    return { ok: true, versions };
  }
  let a: unknown;
  try { a = JSON.parse(readFileSync(af, "utf8")); } catch { a = undefined; }
  const key = typeof a === "object" && a !== null && (a as Record<string, unknown>)["v"] === 1 ? (a as Record<string, unknown>)["key"] : undefined;
  if (typeof key !== "string" || !ed25519PublicKey(key)) return { ok: false, code: "author_json_invalid", detail: 'author.json must be {"v":1,"key":"<Ed25519 public key, base64url>"}' };
  return { ok: true, versions, authorKey: key };
}

/** Runs `orcie plugin <args>`; returns the exit code. */
export function runPluginCli(args: readonly string[], io: PluginCliIo): number {
  const [cmd, ...rest] = args;
  if (cmd === undefined || cmd === "help" || cmd === "--help" || cmd === "-h") {
    io.out(PLUGIN_CLI_USAGE);
    return cmd === undefined ? 1 : 0;
  }
  const opts = parseArgs(rest, cmd === "keygen" ? ["--key"] : cmd === "pack" ? ["--out"] : cmd === "publish" ? ["--key"] : [], cmd === "publish" ? ["--no-pr"] : []);
  if (typeof opts === "string" || !["keygen", "pack", "publish"].includes(cmd)) {
    io.err(typeof opts === "string" ? `orcie plugin ${cmd}: ${opts}` : `unknown command: plugin ${cmd}`);
    io.out(PLUGIN_CLI_USAGE);
    return 1;
  }
  const path = (p: string): string => (isAbsolute(p) ? p : resolve(io.cwd, p));
  const keyPath = opts.values["--key"] !== undefined ? path(opts.values["--key"]) : join(io.home, AUTHOR_KEY_FILE);
  if (cmd === "keygen") {
    if (opts.positional.length > 0) return usage(io);
    return keygen(keyPath, io);
  }
  if (opts.positional.length !== 1) return usage(io);
  const dir = path(opts.positional[0]!);
  if (cmd === "pack") return pack(dir, opts.values["--out"] !== undefined ? path(opts.values["--out"]) : undefined, io);
  return publish(dir, keyPath, !opts.flags.has("--no-pr"), io);
}

/** The parsed options, or what is wrong with them. */
function parseArgs(args: readonly string[], valued: readonly string[], bare: readonly string[]): { positional: string[]; values: Record<string, string>; flags: Set<string> } | string {
  const positional: string[] = [];
  const values: Record<string, string> = {};
  const flags = new Set<string>();
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (!a.startsWith("-")) { positional.push(a); continue; }
    const eq = a.indexOf("=");
    const name = eq >= 0 ? a.slice(0, eq) : a;
    if (valued.includes(name)) {
      const v = eq >= 0 ? a.slice(eq + 1) : args[++i];
      if (v === undefined || v === "") return `${name} needs a value`;
      values[name] = v;
    } else if (bare.includes(a)) {
      flags.add(a);
    } else {
      return `unknown option ${a}`;
    }
  }
  return { positional, values, flags };
}

const usage = (io: PluginCliIo): number => { io.out(PLUGIN_CLI_USAGE); return 1; };
const refuse = (io: PluginCliIo, r: Refusal): number => { io.err(`refused (${r.code}): ${r.detail}`); return 1; };

function keygen(file: string, io: PluginCliIo): number {
  const { privateKey } = generateKeyPairSync("ed25519");
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  try {
    writeFileSync(file, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600, flag: "wx" }); // "wx": never overwrites
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return refuse(io, { code: "key_exists", detail: `${file} is already there; it is not overwritten` });
    throw e;
  }
  io.out(`Wrote your plugin author key to ${file}. Keep it private and backed up: every later version of your plugins must be signed with it.`);
  io.out(`Public key: ${ed25519Raw(privateKey)}`);
  return 0;
}

/** Packs and runs checkPackage exactly as a server would on the upload. */
function build(dir: string): { ok: true; bytes: Uint8Array; id: string; version: string } | ({ ok: false } & Refusal) {
  if (!existsSync(dir)) return { ok: false, code: "no_folder", detail: `${dir} isn't there` };
  const bytes = packPlugin(dir);
  const c = checkPackage(bytes);
  if (!c.ok) return { ok: false, code: c.code, detail: c.detail };
  return { ok: true, bytes, id: c.manifest.id, version: c.manifest.version };
}

function pack(dir: string, outFile: string | undefined, io: PluginCliIo): number {
  const b = build(dir);
  if (!b.ok) return refuse(io, b);
  const file = outFile ?? join(io.cwd, `${b.id}-${b.version}.orcieplugin`);
  writeFileSync(file, b.bytes);
  io.out(`Wrote ${file} (${b.bytes.length} bytes).`);
  return 0;
}

function loadKey(file: string): { ok: true; key: KeyObject } | ({ ok: false } & Refusal) {
  if (!existsSync(file)) return { ok: false, code: "no_key", detail: `there is no author key at ${file}. Make one with: orcie plugin keygen` };
  let key: KeyObject;
  try { key = createPrivateKey(readFileSync(file)); } catch { return { ok: false, code: "key_invalid", detail: `${file} isn't a private key` }; }
  if (key.asymmetricKeyType !== "ed25519") return { ok: false, code: "key_invalid", detail: `${file} isn't an Ed25519 key` };
  return { ok: true, key };
}

function publish(dir: string, keyFile: string, pr: boolean, io: PluginCliIo): number {
  const b = build(dir);
  if (!b.ok) return refuse(io, b);
  const { id, version, bytes } = b;
  // The store's CI rebuilds each plugins/<folder> (§4.3), so the .sig has to land next to that source. The folder name needn't be
  // the id (hello-notify holds id "hello", #1575): the id is read from the manifest.
  if (basename(dirname(dir)) !== "plugins") {
    return refuse(io, { code: "not_in_checkout", detail: `publish runs on a plugins/<folder> in an orcie-plugins checkout, and ${dir} isn't one` });
  }
  const folder = basename(dir);
  const repo = dirname(dirname(dir));
  const state = publishedState(dir);
  if (!state.ok) return refuse(io, state);
  const rule = versionRule(version, state.versions);
  if (rule) return refuse(io, rule);
  const k = loadKey(keyFile);
  if (!k.ok) return refuse(io, k);
  const pub = ed25519Raw(k.key);
  if (state.authorKey !== undefined && state.authorKey !== pub) {
    return refuse(io, { code: "author_key_changed", detail: `${id} is published with author key ${state.authorKey}, and ${keyFile} is another key` });
  }
  const sig = encodeSignatureFile(signPackage({ id, version, bytes, privateKey: k.key }));
  // The same check a server makes on install, with the key pinned.
  const c = checkPackage(bytes, { signature: sig, pinnedAuthorKey: state.authorKey ?? pub });
  if (!c.ok) return refuse(io, c);
  mkdirSync(join(dir, "releases"), { recursive: true });
  writeFileSync(join(dir, "releases", `${version}.sig`), sig);
  if (state.authorKey === undefined) writeFileSync(join(dir, "author.json"), `${JSON.stringify({ v: 1, key: pub })}\n`);
  io.out(`Signed ${id} ${version} (sha256 ${c.digest}) and wrote plugins/${folder}/releases/${version}.sig${state.authorKey === undefined ? ` and plugins/${folder}/author.json` : ""}.`);

  const branch = `publish/${id}-${version}`;
  const title = `${id} ${version}`;
  const steps: [string, string[]][] = [
    ["git", ["checkout", "-b", branch]],
    ["git", ["add", "--", `plugins/${folder}`]],
    ["git", ["commit", "-m", title]],
    ["git", ["push", "-u", "origin", branch]],
    ["gh", ["pr", "create", "--title", title, "--body", `Publishes ${id} ${version}. CI rebuilds the package from this source and checks the signature (plugin-store.md §4.3).`]],
  ];
  // The printed form drops the "--" guard (a plugins/<folder> path never starts with "-"), so it reads as one would type it.
  const show = (s: [string, string[]]): string => [s[0], ...s[1].filter((a) => a !== "--").map(quote)].join(" ");
  const printRest = (from: number): void => {
    io.out(`In ${repo}, run:`);
    for (const s of steps.slice(from)) io.out(`  ${show(s)}`);
  };
  if (!pr || io.run("gh", ["--version"], repo).status !== 0) {
    printRest(0);
    return 0;
  }
  for (let i = 0; i < steps.length; i++) {
    const [cmd, a] = steps[i]!;
    if (io.run(cmd, a, repo).status !== 0) {
      io.err(`${show(steps[i]!)} failed.`);
      printRest(i);
      return 1;
    }
  }
  return 0;
}

const quote = (s: string): string => (/^[\w./@:=+-]+$/.test(s) ? s : `'${s.replace(/'/g, "'\\''")}'`);
