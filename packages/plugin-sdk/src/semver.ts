// #1440 slice 1: the small piece of semver the manifest needs (docs/design/plugin-host.md §2). `version` is strict semver;
// `orcieApi` is a range from a fixed subset, so the host never has to guess what a range means. [automapal-orcie-be]

const NUM = "(0|[1-9][0-9]{0,8})";
const IDENT = "(?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)";
const SEMVER = new RegExp(`^${NUM}\\.${NUM}\\.${NUM}(?:-${IDENT}(?:\\.${IDENT})*)?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$`);

/** Strict semver 2.0.0: `1.2.3`, `1.2.3-beta.1`, `1.2.3+build`; no leading zeros, no `v`, at most 64 characters. */
export const isSemver = (v: unknown): v is string => typeof v === "string" && v.length <= 64 && SEMVER.test(v);

type Triple = readonly [number, number, number];
/** A range as `[min, max)`, compared on the release numbers only. */
export interface ApiRange { readonly min: Triple; readonly max: Triple }

const cmp = (a: Triple, b: Triple): number => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
const n = (s: string | undefined): number | undefined => (s === undefined ? undefined : Number(s));
const X = "(?:x|\\*)";
const CARET = new RegExp(`^\\^${NUM}(?:\\.${NUM}(?:\\.${NUM})?)?$`);
const TILDE = new RegExp(`^~${NUM}\\.${NUM}(?:\\.${NUM})?$`);
const PLAIN = new RegExp(`^${NUM}(?:\\.(?:${NUM}|${X})(?:\\.(?:${NUM}|${X}))?)?$`);

/**
 * The `orcieApi` forms the host accepts: `^1`, `^1.2`, `^1.2.3`, `~1.2`, `~1.2.3`, `1`, `1.x`, `1.*`, `1.2`, `1.2.x`, `1.2.3`.
 * Anything else (prereleases, `>=`, `||`, hyphen ranges, spaces) is refused, so a range always stays inside one major version.
 */
export function parseApiRange(s: string): ApiRange | undefined {
  if (s.length > 32) return undefined;
  let m = CARET.exec(s);
  if (m) {
    const a = n(m[1])!, b = n(m[2]), c = n(m[3]);
    const min: Triple = [a, b ?? 0, c ?? 0];
    if (a > 0 || b === undefined) return { min, max: [a + 1, 0, 0] };
    if (b > 0 || c === undefined) return { min, max: [0, b + 1, 0] };
    return { min, max: [0, 0, c + 1] };
  }
  m = TILDE.exec(s);
  if (m) {
    const a = n(m[1])!, b = n(m[2])!;
    return { min: [a, b, n(m[3]) ?? 0], max: [a, b + 1, 0] };
  }
  m = PLAIN.exec(s);
  if (m) {
    const parts = s.split(".");
    const a = Number(parts[0]);
    const b = parts[1] === undefined || /^[x*]$/.test(parts[1]) ? undefined : Number(parts[1]);
    const cs = parts[2];
    if (b === undefined) return cs !== undefined && !/^[x*]$/.test(cs) ? undefined : { min: [a, 0, 0], max: [a + 1, 0, 0] };
    if (cs === undefined || /^[x*]$/.test(cs)) return { min: [a, b, 0], max: [a, b + 1, 0] };
    const c = Number(cs);
    return { min: [a, b, c], max: [a, b, c + 1] };
  }
  return undefined;
}

/** Whether the host's API version (a plain `X.Y.Z`) falls inside the range. */
export function apiSatisfies(r: ApiRange, version: string): boolean {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!m) return false;
  const v: Triple = [Number(m[1]), Number(m[2]), Number(m[3])];
  return cmp(v, r.min) >= 0 && cmp(v, r.max) < 0;
}
