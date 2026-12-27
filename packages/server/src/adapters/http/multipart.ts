// #1440 slice 5 [automapal-orcie-be-2]: the few multipart/form-data bodies the server takes (plugin uploads, plugins-settings-ui.md §8).
// Only what a browser's FormData sends: a boundary, parts with a Content-Disposition name, and their bytes. No nested parts, no
// transfer encodings. Unknown part names are returned for the caller to ignore; a repeated name is refused, so `file` can't be smuggled in twice.

/** The boundary from a `multipart/form-data; boundary=…` header, or undefined for anything else. */
export function multipartBoundary(contentType: string | undefined): string | undefined {
  if (!contentType || !/^multipart\/form-data\s*;/i.test(contentType)) return undefined;
  const m = /;\s*boundary=(?:"([^"]{1,70})"|([^\s;"]{1,70}))/i.exec(contentType);
  return m?.[1] ?? m?.[2];
}

/** The named parts of a multipart body, or undefined when the body isn't one. */
export function parseMultipart(body: Buffer, boundary: string): Map<string, Buffer> | undefined {
  const delim = Buffer.from(`--${boundary}`);
  const parts = new Map<string, Buffer>();
  let at = body.indexOf(delim);
  if (at < 0) return undefined;
  for (;;) {
    at += delim.length;
    // `--` after a delimiter closes the body.
    if (body[at] === 0x2d && body[at + 1] === 0x2d) return parts;
    if (body[at] !== 0x0d || body[at + 1] !== 0x0a) return undefined;
    const headEnd = body.indexOf("\r\n\r\n", at + 2);
    if (headEnd < 0 || headEnd - at > 4096) return undefined;
    const head = body.subarray(at + 2, headEnd).toString("latin1");
    const next = body.indexOf(Buffer.concat([Buffer.from("\r\n"), delim]), headEnd + 4);
    if (next < 0) return undefined;
    const disposition = head.split("\r\n").find((l) => /^content-disposition\s*:/i.test(l));
    const name = disposition && /;\s*name="([^"]*)"/i.exec(disposition)?.[1];
    if (name === undefined || name === "") return undefined;
    if (parts.has(name)) return undefined;
    parts.set(name, body.subarray(headEnd + 4, next));
    at = next + 2;
  }
}
