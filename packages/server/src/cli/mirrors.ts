// D139(c): mirrors for the image builds, for places where Docker Hub, Debian, npm or GitHub are slow or blocked (China). The
// owner sets them in the environment `orcie setup` and `orcie up` run in; each becomes a --build-arg for every image. Nothing
// set: the builds are exactly as before. Each value is checked here first, so a typo fails before Docker runs, and nothing
// but a plain address or image name reaches the build. Author: automapal-backend-dev.

/** The Node image every Dockerfile pins (ARG NODE_IMAGE); a mirror must serve this same tag. */
export const NODE_IMAGE_TAG = "node:24.22.3-slim";
/**
 * The multi-arch index digest of Docker Hub's node:24.22.3-slim (read 2026-12-19; D150: Node 24.22.3 meets DeepSeek Harness's declared engine, ^24.22.3). A mirrored image is pulled by this digest,
 * so Docker checks that the mirror serves exactly that image (lead's D139 rule: a mirror is only a transport). Bump it with
 * NODE_IMAGE_TAG, in one reviewed commit.
 */
export const NODE_IMAGE_DIGEST = "sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530";

export interface Mirrors {
  /** ORCIE_NODE_IMAGE: the pinned Node image from another registry, e.g. `registry.example.cn/library/node:24.22.3-slim`. */
  readonly nodeImage?: string;
  /** ORCIE_NPM_REGISTRY: an npm registry. Every image install is from a lockfile, so npm checks each tarball's committed hash. */
  readonly npmRegistry?: string;
  /** ORCIE_APT_MIRROR: a Debian mirror's base (serving /debian and /debian-security). apt still checks every signature. */
  readonly aptMirror?: string;
  /** ORCIE_PROTOC_BASE: a mirror of protobuf's GitHub releases folder. The SHA-256 pin still decides what is accepted. */
  readonly protocBase?: string;
  /** ORCIE_FFMPEG_BASE: a mirror of ffmpeg-static's GitHub releases folder (#196). Its size and SHA-256 pins still decide. */
  readonly ffmpegBase?: string;
  /** ORCIE_WHISPER_SRC_BASE: a mirror of whisper.cpp's GitHub tag archives (#196). Its size and SHA-256 pins still decide. */
  readonly whisperSrcBase?: string;
  /**
   * ORCIE_WHISPER_BASE: a mirror of the speech model's folder (Hugging Face's ggerganov/whisper.cpp), written into the image for
   * watch-video, which fetches the model on first use (#196). Its size and SHA-256 pins still decide, at every use.
   */
  readonly whisperBase?: string;
}

/** A plain http(s) address: a host, maybe a port and a path; no credentials, query, fragment, spaces or quotes. */
const URL_OK = /^https?:\/\/[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?(?::[0-9]{1,5})?(?:\/[A-Za-z0-9._~%+-]+)*\/?$/;
/** A registry path ending in the pinned Node image: host[:port]/path.../node:<tag>. */
const IMAGE_OK = new RegExp(`^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?(?::[0-9]{1,5})?(?:/[a-z0-9._-]+)*/${NODE_IMAGE_TAG.replace(/[.]/g, "\\.")}$`);

/** Reads and checks the seven settings. A value that is set but malformed is an error naming the setting. */
export function mirrorsFromEnv(env: Readonly<Record<string, string | undefined>>): { ok: true; mirrors: Mirrors } | { ok: false; error: string } {
  const m: { -readonly [K in keyof Mirrors]: string } = {};
  const url = (key: string, field: "npmRegistry" | "aptMirror" | "protocBase" | "ffmpegBase" | "whisperSrcBase" | "whisperBase"): string | undefined => {
    const v = env[key]?.trim();
    if (!v) return undefined;
    if (v.length > 300 || !URL_OK.test(v)) return `${key} must be a plain http(s) address, like https://mirror.example.org/path`;
    m[field] = v.replace(/\/+$/, "");
    return undefined;
  };
  const errs = [url("ORCIE_NPM_REGISTRY", "npmRegistry"), url("ORCIE_APT_MIRROR", "aptMirror"), url("ORCIE_PROTOC_BASE", "protocBase"), url("ORCIE_FFMPEG_BASE", "ffmpegBase"), url("ORCIE_WHISPER_SRC_BASE", "whisperSrcBase"), url("ORCIE_WHISPER_BASE", "whisperBase")];
  const img = env["ORCIE_NODE_IMAGE"]?.trim();
  if (img) {
    if (img.length > 300 || !IMAGE_OK.test(img)) errs.push(`ORCIE_NODE_IMAGE must be a registry path ending in /${NODE_IMAGE_TAG}, like registry.example.org/library/${NODE_IMAGE_TAG}`);
    else m.nodeImage = img;
  }
  const error = errs.find((e) => e !== undefined);
  return error ? { ok: false, error } : { ok: true, mirrors: m };
}

/** The --build-arg flags for these mirrors (none when nothing is set). */
export function mirrorBuildArgs(m: Mirrors | undefined): string[] {
  if (!m) return [];
  const pairs: [string, string | undefined][] = [["NODE_IMAGE", m.nodeImage ? `${m.nodeImage}@${NODE_IMAGE_DIGEST}` : undefined], ["NPM_REGISTRY", m.npmRegistry], ["APT_MIRROR", m.aptMirror], ["PROTOC_BASE", m.protocBase], ["FFMPEG_BASE", m.ffmpegBase], ["WHISPER_SRC_BASE", m.whisperSrcBase], ["WHISPER_BASE", m.whisperBase]];
  return pairs.flatMap(([k, v]) => (v ? ["--build-arg", `${k}=${v}`] : []));
}
