// #1440 slice 5 [automapal-orcie-be-2]: the plugin upload's multipart reader (plugins-settings-ui.md §8).
import { describe, expect, it } from "vitest";
import { multipartBoundary, parseMultipart } from "../../src/adapters/http/multipart.js";

const B = "----orcieB0undary";
const part = (name: string, body: string, extra = "") => `--${B}\r\nContent-Disposition: form-data; name="${name}"${extra}\r\n\r\n${body}\r\n`;
const of = (s: string) => parseMultipart(Buffer.from(s, "latin1"), B);
const text = (m: Map<string, Buffer> | undefined) => (m ? Object.fromEntries([...m].map(([k, v]) => [k, v.toString("latin1")])) : undefined);

describe("#1440 slice 5: multipartBoundary", () => {
  it("reads a bare or quoted boundary of 1–70 characters from multipart/form-data only", () => {
    expect(multipartBoundary(`multipart/form-data; boundary=${B}`)).toBe(B);
    expect(multipartBoundary(`Multipart/Form-Data; charset=utf-8; boundary="a b:c"`)).toBe("a b:c");
    expect(multipartBoundary(`multipart/form-data; boundary=${"x".repeat(70)}`)).toBe("x".repeat(70));
    expect(multipartBoundary(`multipart/form-data; boundary="${"x".repeat(71)}"`)).toBeUndefined();
    expect(multipartBoundary("multipart/form-data")).toBeUndefined();
    expect(multipartBoundary(`multipart/mixed; boundary=${B}`)).toBeUndefined();
    expect(multipartBoundary("application/json")).toBeUndefined();
    expect(multipartBoundary(undefined)).toBeUndefined();
  });
});

describe("#1440 slice 5: parseMultipart", () => {
  it("returns each named part's bytes exactly, binary and CRLFs inside included, and keeps unknown names", () => {
    const bin = "\x00\xff\r\n--not-the-boundary\r\n\x1f\x8b";
    const m = of(`preamble\r\n${part("file", bin, '; filename="p.tgz"\r\nContent-Type: application/gzip')}${part("sig", "S")}${part("other", "")}--${B}--\r\n`);
    expect(text(m)).toEqual({ file: bin, sig: "S", other: "" });
  });

  it("is what undici's FormData sends", async () => {
    const fd = new FormData();
    fd.append("file", new Blob([new Uint8Array([0, 1, 2, 13, 10, 255])]), "p.tgz");
    fd.append("sig", new Blob([new Uint8Array([9])]));
    const r = new Response(fd);
    const boundary = multipartBoundary(r.headers.get("content-type") ?? undefined)!;
    const m = parseMultipart(Buffer.from(await r.arrayBuffer()), boundary)!;
    expect([...m.get("file")!]).toEqual([0, 1, 2, 13, 10, 255]);
    expect([...m.get("sig")!]).toEqual([9]);
  });

  it("refuses a body that isn't well formed", () => {
    expect(of("no delimiter at all")).toBeUndefined();
    expect(of(`--${B}Content-Disposition: form-data; name="file"\r\n\r\nx\r\n--${B}--`)).toBeUndefined(); // no CRLF after the delimiter
    expect(of(`--${B}\r\nContent-Disposition: form-data; name="file"\r\nx`)).toBeUndefined(); // headers never end
    expect(of(`--${B}\r\nX-Pad: ${"a".repeat(5000)}\r\nContent-Disposition: form-data; name="file"\r\n\r\nx\r\n--${B}--`)).toBeUndefined(); // headers too long
    expect(of(`${part("file", "x")}`)).toBeUndefined(); // no closing delimiter
    expect(of(`--${B}\r\nContent-Type: text/plain\r\n\r\nx\r\n--${B}--`)).toBeUndefined(); // no name
    expect(of(`${part("", "x")}--${B}--`)).toBeUndefined(); // empty name
    expect(of(`${part("file", "a")}${part("file", "b")}--${B}--`)).toBeUndefined(); // `file` twice
  });

  it("stops at the closing delimiter", () => {
    expect(text(of(`${part("file", "x")}--${B}--\r\n${part("sig", "late")}`))).toEqual({ file: "x" });
    expect(text(of(`--${B}--`))).toEqual({});
  });
});
