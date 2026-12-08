// D94: where a Google sign-in lands afterwards. The page passes its own path (`return=`); only a same-site path is kept, anything
// else lands on "/". Pure. The value goes into a Location header, so it must not be able to name another host or break the header.
const MAX = 512;
/** Characters allowed in the path, query and fragment: unreserved, sub-delims, ":", "@", "/", "?", "#" and "%" escapes. */
const SAFE = /^\/[A-Za-z0-9\-._~!$&'()*+,;=:@/?#%]*$/;

export function safeReturn(v: string | null | undefined): string {
  if (typeof v !== "string" || v.length === 0 || v.length > MAX) return "/";
  if (!SAFE.test(v)) return "/";                                  // a backslash, space, control character or non-ASCII
  if (v.startsWith("//")) return "/";                             // protocol-relative: another host
  if (/%(?:2f|5c|0[0-9a-f]|1[0-9a-f]|7f)/i.test(v)) return "/";   // an escaped slash, backslash or control character
  // A "." or ".." path segment (also as %2e, any case, decoded once): the browser removes it, so /./api/x would land on /api/x.
  // Only the path counts; a dot segment in the query or fragment is kept.
  const path = v.split(/[?#]/, 1)[0]!;
  if (path.split("/").some((seg) => { const d = seg.replace(/%2e/gi, "."); return d === "." || d === ".."; })) return "/";
  if (/^\/api(?:\/|$|\?|#)/.test(v)) return "/";                  // never back into an API route
  return v;
}
