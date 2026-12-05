export declare const REDACTED = "[redacted]";
export declare const passwordMarker: (service: string) => string;
export interface RedactSecret {
    secret: string;
    service: string;
    granted: boolean;
}
export interface RedactCounts {
    granted: number;
    ungranted: number;
}
/** A redactor built once per turn from the workspace's secrets. Matching is by a trie walk from each position (leftmost, longest). */
export interface Redactor {
    readonly empty: boolean;
    /** Redacts a whole text (posts, tool arguments, log lines). */
    text(s: string): string;
    /** The same for a log line or error about the turn: not counted, no onHit, so a logged copy is never a second "guess". */
    quiet(s: string): string;
    /** A streaming redactor: push() returns what is safe to emit now, holding back only a tail that starts some secret. */
    stream(): {
        push(chunk: string): string;
        flush(): string;
    };
    /** Matches replaced so far by this redactor, in all its uses. */
    counts(): RedactCounts;
}
export declare function createRedactor(secrets: readonly RedactSecret[], onHit?: (s: RedactSecret) => void): Redactor;
export declare const REDACT_MAX_DEPTH = 32;
/**
 * Redacts every string inside a JSON-like value (tool arguments): values and object keys alike. Past REDACT_MAX_DEPTH it
 * fails closed: the whole nested value becomes [redacted] rather than being passed on unread (QA on 5f10fd2).
 */
export declare function redactDeep(r: Redactor, v: unknown, depth?: number): unknown;
