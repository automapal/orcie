// #1633 gap 7 [automapal-orcie-be-2]: search and paging for GET /api/people. The list keeps its order (owners first, then by
// created time, then id); a cursor is the last row's place in that order, so a page never repeats or skips a person even when
// people are added or removed between pages.

/** A person's place in the list order. */
export type PersonKey = readonly [owner: 0 | 1, createdAt: string, id: string];

export const PEOPLE_PAGE_MAX = 200;

export const personKey = (p: { id: string; role: string; createdAt: string }): PersonKey => [p.role === "owner" ? 0 : 1, p.createdAt, p.id];

/** Negative when `a` comes first in the list, positive when `b` does. */
export function comparePersonKey(a: PersonKey, b: PersonKey): number {
  if (a[0] !== b[0]) return a[0] - b[0];
  if (a[1] !== b[1]) return a[1] < b[1] ? -1 : 1;
  return a[2] === b[2] ? 0 : a[2] < b[2] ? -1 : 1;
}

export const encodePersonCursor = (k: PersonKey): string => Buffer.from(JSON.stringify(k), "utf8").toString("base64url");

export function decodePersonCursor(s: string): PersonKey | undefined {
  if (s.length === 0 || s.length > 400 || !/^[A-Za-z0-9_-]+$/.test(s)) return undefined;
  try {
    const v: unknown = JSON.parse(Buffer.from(s, "base64url").toString("utf8"));
    if (!Array.isArray(v) || v.length !== 3) return undefined;
    const [o, c, id] = v as unknown[];
    if ((o !== 0 && o !== 1) || typeof c !== "string" || typeof id !== "string" || c.length > 100 || id.length === 0 || id.length > 100) return undefined;
    return [o, c, id];
  } catch { return undefined; }
}

export type PeoplePage =
  | { readonly ok: true; readonly q?: string; readonly limit?: number; readonly after?: PersonKey }
  | { readonly ok: false; readonly code: "bad_query" | "bad_limit" | "bad_cursor" };

/** Reads ?q=, ?limit= and ?cursor=. An empty q is no filter; a cursor needs a limit (it is a page's continuation). */
export function peoplePage(params: URLSearchParams): PeoplePage {
  const rawQ = params.get("q"), rawL = params.get("limit"), rawC = params.get("cursor");
  let q: string | undefined, limit: number | undefined, after: PersonKey | undefined;
  if (rawQ !== null) {
    const t = rawQ.trim().toLowerCase();
    if (t.length > 100) return { ok: false, code: "bad_query" };
    if (t.length > 0) q = t;
  }
  if (rawL !== null) {
    if (!/^[1-9][0-9]{0,2}$/.test(rawL) || Number(rawL) > PEOPLE_PAGE_MAX) return { ok: false, code: "bad_limit" };
    limit = Number(rawL);
  }
  if (rawC !== null) {
    after = decodePersonCursor(rawC);
    if (after === undefined || limit === undefined) return { ok: false, code: "bad_cursor" };
  }
  return { ok: true, ...(q !== undefined ? { q } : {}), ...(limit !== undefined ? { limit } : {}), ...(after !== undefined ? { after } : {}) };
}
