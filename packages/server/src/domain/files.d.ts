/** `f_` plus 22 URL-safe characters (16 random bytes); nothing from the client is in it. */
export declare const isFileId: (s: unknown) => s is string;
/**
 * The name the owner sent (`X-Orcie-File-Name`, percent-encoded UTF-8) as it is shown: its base name only (no directory, no
 * "." or ".."), the characters above removed, trimmed, at most FILE_LIMITS.nameMax characters (code points, never half a
 * surrogate pair), "file" if nothing is left. It is shown only, never used as a path.
 */
export declare function cleanFileName(header: string | undefined): string;
/**
 * The stored type, read from the first bytes only; the declared type and the name are never used. Images on
 * INLINE_IMAGE_TYPES, PDF, ZIP (and the office formats built on it), gzip; text that is valid UTF-8 with no NUL is text/plain,
 * except markup (it starts with "<": HTML, SVG, XML), which is stored as application/octet-stream like anything unknown, so
 * nothing that could run in a browser is ever stored as itself.
 */
export declare function detectType(head: Uint8Array): string;
export declare const isInlineImage: (contentType: string) => boolean;
/**
 * Content-Disposition for a stored name: `filename*=UTF-8''<percent-encoded>` plus an ASCII `filename="..."` fallback with
 * quotes, backslashes and every control or non-ASCII character dropped, so no name can break the header (contract files.ts).
 */
export declare function contentDisposition(kind: "inline" | "attachment", name: string): string;
/** Unattached uploads go after this long (contract files.ts). */
export declare const UNATTACHED_TTL_MS: number;
/**
 * The instance total (FILE_LIMITS.instanceBytes) with uploads in progress counted as their bytes arrive (#84): each upload
 * takes from the same budget, so parallel uploads cannot together go past the limit. `stored` is what is on disk now; an
 * upload's bytes move from in-progress to stored when it is committed, and its claim ends then (or when it is refused).
 */
export declare function uploadBudget(limit: number, stored: () => number): {
    /** One upload's claim on the budget. */
    start(): {
        /** Adds `n` bytes; false (and nothing added) when they would take the total past the limit. */
        take(n: number): boolean;
        /** Ends the claim; call it once the upload is stored (its bytes now in `stored`) or refused. */
        release(): void;
    };
    inProgress: () => number;
};
/** #83: how much more of a refused upload is read, and for how long, before its connection is cut. */
export declare const UPLOAD_DRAIN_BYTES: number;
export declare const UPLOAD_DRAIN_MS = 2000;
