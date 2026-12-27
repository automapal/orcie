// #1440 slice 1: the one rule for a path inside a plugin package (docs/design/plugin-host.md §7). [automapal-orcie-be]
import { PLUGIN_LIMITS } from "@orcie/contract";

// Control characters, backslashes and the characters Windows refuses in names, so a package unpacks the same everywhere.
const BAD_CHARS = /[\u0000-\u001f\u007f\\:*?"<>|]/;

/**
 * The normalised form of a package path (leading `./` dropped), or undefined if it is absolute, has a drive letter, a
 * backslash or control character, or a `.`, `..` or empty segment.
 */
export function safePath(p: string): string | undefined {
  let s = p;
  while (s.startsWith("./")) s = s.slice(2);
  if (s.length === 0 || s.length > PLUGIN_LIMITS.pathChars || s.startsWith("/") || BAD_CHARS.test(s)) return undefined;
  if (s.split("/").some((seg) => seg === "" || seg === "." || seg === "..")) return undefined;
  return s;
}
