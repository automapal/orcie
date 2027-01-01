// D77: a scrubber for known token and key shapes, run on tool-call detail before it is stored (after the vault redaction). A net
// for credentials that are not vault entries (an API key a tool printed, a bearer header in a fetched page); it cannot catch
// every secret, and nothing that is not stored can leak through the detail route.
const PATTERNS: ReadonlyArray<[RegExp, string]> = [
  [/\bsk-ant-[A-Za-z0-9_-]{16,}/g, "[token:anthropic]"],
  [/\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}/g, "[token:openai]"],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b/g, "[token:github]"],
  [/\bgithub_pat_[A-Za-z0-9_]{40,}\b/g, "[token:github]"],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, "[token:slack]"],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, "[token:aws]"],
  [/\bAIza[0-9A-Za-z_-]{35}\b/g, "[token:google]"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, "[token:jwt]"],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, "[private key]"],
  [/\b(Bearer|Basic|token)\s+[A-Za-z0-9._~+/=-]{16,}/gi, "$1 [token]"],
  // Platform agent and hook tokens are exactly 48 or 64 hex characters. Only those lengths: a 40-character git commit hash
  // (and anything else of another length) stays readable (QA).
  [/\b(?:[0-9a-f]{64}|[0-9a-f]{48})\b/gi, "[token:hex]"],
];

/**
 * #207: the kind of credential a person's message or answer holds, or undefined. The same shapes as the scrubber, without the
 * hex and the bare `token <word>` rules, which a person's ordinary text (a sha256, "token abc…") would trip.
 */
const CREDENTIAL: ReadonlyArray<[RegExp, string]> = PATTERNS
  .filter(([, to]) => to !== "[token:hex]" && to !== "$1 [token]")
  .map(([re, to]) => [new RegExp(re.source, re.flags.replace("g", "")), to.replace(/^\[(?:token:)?|\]$/g, "")] as [RegExp, string])
  .concat([[/\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{16,}/i, "bearer"]]);

export function findCredential(text: string): string | undefined {
  for (const [re, kind] of CREDENTIAL) if (re.test(text)) return kind;
  return undefined;
}

/**
 * #211 (Q47) [automapal-orcie-be-4]: whether `text` holds any of `secrets` whole. Its time depends on the lengths only, never on
 * the contents: every secret is compared at every offset, code unit by code unit, with no early exit (String.includes stops at
 * the first mismatch and .some at the first hit, so how long a refusal took would tell how much of a guess was right).
 */
export function holdsAnySecret(text: string, secrets: readonly string[]): boolean {
  let hit = 0;
  for (const s of secrets) {
    const n = s.length;
    if (n === 0) continue;
    for (let i = 0; i + n <= text.length; i++) {
      let diff = 0;
      for (let j = 0; j < n; j++) diff |= text.charCodeAt(i + j) ^ s.charCodeAt(j);
      hit |= (diff - 1) >>> 31; // 1 when diff is 0 (no code unit differed), else 0: no branch on the contents
    }
  }
  return hit === 1;
}

export function scrubTokens(text: string): string {
  let out = text;
  for (const [re, to] of PATTERNS) out = out.replace(re, to);
  return out;
}

/** Cuts text to at most `max` bytes of UTF-8 without splitting a character. */
export function capUtf8(text: string, max: number): { text: string; bytes: number; truncated: boolean } {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= max) return { text, bytes: buf.length, truncated: false };
  let end = max;
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) end--; // not in the middle of a multi-byte character
  return { text: buf.subarray(0, end).toString("utf8"), bytes: buf.length, truncated: true };
}
