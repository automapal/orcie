// #1672 slice 5 web part 2 (d1672 §8, §9) [automapal-orcie-fe-2]: the answer of GET /api/access/me, read defensively (an
// unknown verb is dropped). Q200 (D3667) removed the "who can do what here" table and its helpers [automapal-orcie-fe-3].
import { isPermission } from "./contract";
import type { Permission } from "./contract";

/** GET /api/access/me: the verbs held here. A list with no valid verb is an empty list; not a list is undefined. */
export function parseAccessMe(body: unknown): readonly Permission[] | undefined {
  const list = (body as { perms?: unknown } | null)?.perms;
  if (!Array.isArray(list)) return undefined;
  return [...new Set(list.filter(isPermission))];
}
