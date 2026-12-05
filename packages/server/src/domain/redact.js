// Vault redaction (spec 07.3, V 1b): no vault secret leaves a turn in the agent's text, its posts, its tool arguments or the log.
// Every grantable secret in the workspace (8 characters or more) is replaced: one granted to this agent by [password:<service>],
// any other by a plain [redacted] that names nothing. The longest match wins where secrets overlap.
// A marker cannot hide that a guessed value was right (unrelated text comes back unchanged). The real defence against guessing
// is the 8-character floor and the strength of the owner's secrets; the audit row vault.redacted_ungranted makes guessing visible.
// Ported from legacy/import @ 6e5c523 server/src/vault.ts `redact` (split/join, longest first); the trie, the stream hold-back
// and the ungranted marker are new here.
import { VAULT_MIN_GRANTABLE } from "@orcie/contract";
export const REDACTED = "[redacted]";
export const passwordMarker = (service) => `[password:${service}]`;
export function createRedactor(secrets, onHit) {
    const root = { next: new Map() };
    // Granted wins over ungranted for the same value, so the agent sees the name of what it was given.
    for (const s of [...secrets].sort((a, b) => Number(a.granted) - Number(b.granted))) {
        if (s.secret.length < VAULT_MIN_GRANTABLE)
            continue;
        let n = root;
        for (let k = 0; k < s.secret.length; k++) {
            const ch = s.secret[k];
            let m = n.next.get(ch);
            if (!m) {
                m = { next: new Map() };
                n.next.set(ch, m);
            }
            n = m;
        }
        n.end = s;
    }
    const counts = { granted: 0, ungranted: 0 };
    const hit = (s, count) => {
        if (count) {
            if (s.granted)
                counts.granted++;
            else
                counts.ungranted++;
            onHit?.(s);
        }
        return s.granted ? passwordMarker(s.service) : REDACTED;
    };
    /**
     * Scans buf. With final=false it stops at the first position whose trie walk reaches the end of buf still inside the trie:
     * that tail could still become (a longer) secret, so it is held back. Returns [emitted, held]. Cost: one walk of at most the
     * longest secret per position; the held tail is at most that long, so each push costs its chunk plus the tail.
     */
    const scan = (buf, final, count = true) => {
        let out = "";
        let i = 0;
        while (i < buf.length) {
            let n = root;
            let j = i;
            let best;
            let bestEnd = i;
            while (j < buf.length && (n = n.next.get(buf[j])) !== undefined) {
                j++;
                if (n.end) {
                    best = n.end;
                    bestEnd = j;
                }
            }
            if (!final && j === buf.length && n !== undefined && n.next.size > 0)
                return [out, buf.slice(i)];
            if (best) {
                out += hit(best, count);
                i = bestEnd;
            }
            else {
                out += buf[i];
                i++;
            }
        }
        return [out, ""];
    };
    const empty = root.next.size === 0;
    return {
        empty,
        text(s) { return empty || s.length === 0 ? s : scan(s, true)[0]; },
        quiet(s) { return empty || s.length === 0 ? s : scan(s, true, false)[0]; },
        stream() {
            let held = "";
            return {
                push(chunk) {
                    if (empty)
                        return chunk;
                    const [out, rest] = scan(held + chunk, false);
                    held = rest;
                    return out;
                },
                flush() { const r = held; held = ""; return empty || r.length === 0 ? r : scan(r, true)[0]; },
            };
        },
        counts() { return { ...counts }; },
    };
}
export const REDACT_MAX_DEPTH = 32;
/**
 * Redacts every string inside a JSON-like value (tool arguments): values and object keys alike. Past REDACT_MAX_DEPTH it
 * fails closed: the whole nested value becomes [redacted] rather than being passed on unread (QA on 5f10fd2).
 */
export function redactDeep(r, v, depth = 0) {
    if (r.empty)
        return v;
    if (depth > REDACT_MAX_DEPTH)
        return REDACTED;
    if (typeof v === "string")
        return r.text(v);
    if (Array.isArray(v))
        return v.map((x) => redactDeep(r, x, depth + 1));
    if (v !== null && typeof v === "object")
        return Object.fromEntries(Object.entries(v).map(([k, x]) => [r.text(k), redactDeep(r, x, depth + 1)]));
    return v;
}
