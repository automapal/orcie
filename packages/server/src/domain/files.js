// Files in conversations (G5, spec 03.5, D15, contract files.ts). Pure rules: names, ids and the type read from the bytes.
// No I/O (docs/ARCHITECTURE.md section 11).
import { FILE_ID_PATTERN, FILE_LIMITS, INLINE_IMAGE_TYPES } from "@orcie/contract";
/** `f_` plus 22 URL-safe characters (16 random bytes); nothing from the client is in it. */
export const isFileId = (s) => typeof s === "string" && FILE_ID_PATTERN.test(s);
/**
 * Characters never kept in a shown name: C0 and C1 controls, DEL, bidi embeddings, overrides and isolates (U+202A-202E,
 * U+2066-2069), the LRM, RLM and ALM marks, zero-width characters, the soft hyphen, U+180E and the BOM. A name built to display in a misleading order
 * cannot survive this (QA's G5 list).
 */
const STRIP = /[\u0000-\u001f\u007f-\u009f\u00ad\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2069\u061c\ufeff]/g;
/**
 * The name the owner sent (`X-Orcie-File-Name`, percent-encoded UTF-8) as it is shown: its base name only (no directory, no
 * "." or ".."), the characters above removed, trimmed, at most FILE_LIMITS.nameMax characters (code points, never half a
 * surrogate pair), "file" if nothing is left. It is shown only, never used as a path.
 */
export function cleanFileName(header) {
    let s = "";
    if (typeof header === "string" && header.length <= 8000) {
        try {
            s = decodeURIComponent(header);
        }
        catch {
            s = "";
        }
    }
    s = s.replace(STRIP, "");
    s = s.split(/[/\\]/).pop() ?? "";
    s = s.trim();
    if (s === "." || s === "..")
        s = "";
    s = [...s].slice(0, FILE_LIMITS.nameMax).join("").trim();
    return s || "file";
}
const starts = (b, sig, at = 0) => b.length >= at + sig.length && sig.every((x, i) => b[at + i] === x);
const ascii = (b, s, at = 0) => starts(b, [...s].map((c) => c.charCodeAt(0)), at);
/**
 * The stored type, read from the first bytes only; the declared type and the name are never used. Images on
 * INLINE_IMAGE_TYPES, PDF, ZIP (and the office formats built on it), gzip; text that is valid UTF-8 with no NUL is text/plain,
 * except markup (it starts with "<": HTML, SVG, XML), which is stored as application/octet-stream like anything unknown, so
 * nothing that could run in a browser is ever stored as itself.
 */
export function detectType(head) {
    if (starts(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
        return "image/png";
    if (starts(head, [0xff, 0xd8, 0xff]))
        return "image/jpeg";
    if (ascii(head, "GIF87a") || ascii(head, "GIF89a"))
        return "image/gif";
    if (ascii(head, "RIFF") && ascii(head, "WEBP", 8))
        return "image/webp";
    if (ascii(head, "%PDF-"))
        return "application/pdf";
    if (starts(head, [0x50, 0x4b, 0x03, 0x04]))
        return "application/zip";
    if (starts(head, [0x1f, 0x8b]))
        return "application/gzip";
    if (head.length > 0 && !head.includes(0)) {
        let text;
        const whole = trimPartial(head);
        if (whole.length === 0)
            return "application/octet-stream";
        try {
            text = new TextDecoder("utf-8", { fatal: true }).decode(whole);
        }
        catch {
            return "application/octet-stream";
        }
        if (/^\ufeff?\s*</.test(text))
            return "application/octet-stream"; // HTML, SVG, XML: never text/html or image/svg+xml
        return "text/plain; charset=utf-8";
    }
    return "application/octet-stream";
}
/** The head may end inside a UTF-8 sequence: drop an incomplete last character so a valid file is not called binary. */
function trimPartial(b) {
    let i = b.length - 1, n = 0;
    while (i >= 0 && n < 3 && (b[i] & 0xc0) === 0x80) {
        i--;
        n++;
    }
    if (i < 0)
        return b;
    const lead = b[i];
    const need = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1;
    return need > n + 1 ? b.subarray(0, i) : b;
}
export const isInlineImage = (contentType) => INLINE_IMAGE_TYPES.includes(contentType);
/**
 * Content-Disposition for a stored name: `filename*=UTF-8''<percent-encoded>` plus an ASCII `filename="..."` fallback with
 * quotes, backslashes and every control or non-ASCII character dropped, so no name can break the header (contract files.ts).
 */
export function contentDisposition(kind, name) {
    const fallback = name.replace(/[^\x20-\x7e]|["\\]/g, "").trim() || "file";
    const star = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    return `${kind}; filename="${fallback}"; filename*=UTF-8''${star}`;
}
/** Unattached uploads go after this long (contract files.ts). */
export const UNATTACHED_TTL_MS = 24 * 60 * 60 * 1000;
/**
 * The instance total (FILE_LIMITS.instanceBytes) with uploads in progress counted as their bytes arrive (#84): each upload
 * takes from the same budget, so parallel uploads cannot together go past the limit. `stored` is what is on disk now; an
 * upload's bytes move from in-progress to stored when it is committed, and its claim ends then (or when it is refused).
 */
export function uploadBudget(limit, stored) {
    let inProgress = 0;
    return {
        /** One upload's claim on the budget. */
        start() {
            let mine = 0;
            let open = true;
            return {
                /** Adds `n` bytes; false (and nothing added) when they would take the total past the limit. */
                take(n) {
                    if (!open || stored() + inProgress + n > limit)
                        return false;
                    mine += n;
                    inProgress += n;
                    return true;
                },
                /** Ends the claim; call it once the upload is stored (its bytes now in `stored`) or refused. */
                release() { if (open) {
                    open = false;
                    inProgress -= mine;
                    mine = 0;
                } },
            };
        },
        inProgress: () => inProgress,
    };
}
/** #83: how much more of a refused upload is read, and for how long, before its connection is cut. */
export const UPLOAD_DRAIN_BYTES = 1024 * 1024;
export const UPLOAD_DRAIN_MS = 2000;
