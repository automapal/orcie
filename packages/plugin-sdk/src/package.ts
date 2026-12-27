// #1440 slice 1: every check a package passes before the owner is asked to approve it (docs/design/plugin-host.md §7, §8).
// In order: the file's size, the tar (paths, links, limits), the manifest (present, ≤ 64 KB, UTF-8 JSON, §2 rules, orcieApi),
// the entry file, then the signatures. Pure: the caller reads the upload and the `.sig`, and decides what to do. [automapal-orcie-be]
import { PLUGIN_LIMITS, PLUGIN_MANIFEST_FILE, type PluginBadge, type PluginManifest } from "@orcie/contract";
import { validateManifest, type ManifestProblem } from "./manifest.js";
import { sha256Hex, verifyPackageSignatures, type OrciePluginKey } from "./signature.js";
import { readTar, type PackageFile } from "./tar.js";

export interface CheckedPackage {
  readonly ok: true;
  readonly manifest: PluginManifest;
  /** SHA-256 (hex) of the package file as given. */
  readonly digest: string;
  readonly files: readonly PackageFile[];
  readonly badge: PluginBadge;
  readonly authorKey?: string;
  readonly orcieKid?: string;
  /** Why an Orcie signature present in the `.sig` wasn't accepted. */
  readonly reason?: string;
}
export interface RefusedPackage { readonly ok: false; readonly code: string; readonly detail: string; readonly problems?: readonly ManifestProblem[] }
export type PackageCheck = CheckedPackage | RefusedPackage;

export interface CheckOptions {
  /** The host's plugin API version; `PLUGIN_API_VERSION` by default. */
  readonly api?: string;
  /** The `.sig` file's bytes, if the package came with one. */
  readonly signature?: Uint8Array;
  readonly orcieKeys?: readonly OrciePluginKey[];
  /** The author key pinned when this plugin id was first installed. */
  readonly pinnedAuthorKey?: string;
}

export function checkPackage(bytes: Uint8Array, o: CheckOptions = {}): PackageCheck {
  const tar = readTar(bytes);
  if (!tar.ok) return tar;
  const mf = tar.files.find((f) => f.path === PLUGIN_MANIFEST_FILE);
  if (!mf) return { ok: false, code: "manifest_missing", detail: `the package has no ${PLUGIN_MANIFEST_FILE} at its root` };
  if (mf.size > PLUGIN_LIMITS.manifestBytes) return { ok: false, code: "manifest_too_large", detail: `${PLUGIN_MANIFEST_FILE} is over ${PLUGIN_LIMITS.manifestBytes} bytes` };
  let raw: unknown;
  try { raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(mf.data)); } catch {
    return { ok: false, code: "manifest_json", detail: `${PLUGIN_MANIFEST_FILE} isn't valid UTF-8 JSON` };
  }
  const m = validateManifest(raw, { api: o.api });
  if (!m.ok) return { ok: false, code: "manifest_invalid", detail: m.problems.map((p) => p.message).join("; "), problems: m.problems };
  const manifest = m.manifest;
  if (!tar.files.some((f) => f.path === manifest.entry)) return { ok: false, code: "entry_missing", detail: `the entry "${manifest.entry}" isn't a file in the package` };
  const digest = sha256Hex(bytes);
  const s = verifyPackageSignatures({ id: manifest.id, version: manifest.version, digest, signature: o.signature, orcieKeys: o.orcieKeys, pinnedAuthorKey: o.pinnedAuthorKey });
  if (!s.ok) return s;
  return {
    ok: true, manifest, digest, files: tar.files, badge: s.badge,
    ...(s.authorKey !== undefined ? { authorKey: s.authorKey } : {}),
    ...(s.orcieKid !== undefined ? { orcieKid: s.orcieKid } : {}),
    ...(s.reason !== undefined ? { reason: s.reason } : {}),
  };
}
