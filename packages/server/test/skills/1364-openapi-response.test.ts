// #1364 slice 5, part 2: reading the connector's response and diffing a re-import (docs/design/agent-skills-mcp.md §10.3).
// One test per rule. Author: [automapal-orcie-be-4].
import { describe, expect, it } from "vitest";
import { MCP_LIMITS } from "../../src/domain/mcp-connectors.js";
import {
  diffOpenApiImport, OpenApiCallError, readOpenApiResponse, type OpenApiStoredOp,
} from "../../src/domain/mcp-openapi.js";

const enc = (s: string) => new TextEncoder().encode(s);

function callErr(fn: () => unknown): OpenApiCallError {
  try { fn(); } catch (e) { if (e instanceof OpenApiCallError) return e; throw e; }
  throw new Error("expected an OpenApiCallError");
}

describe("readOpenApiResponse", () => {
  it("returns the status and parsed JSON", () => {
    expect(readOpenApiResponse(200, "application/json; charset=utf-8", enc('{"a":1}'))).toEqual({ status: 200, ok: true, kind: "json", json: { a: 1 }, text: '{"a":1}', truncated: false });
    expect(readOpenApiResponse(201, "application/problem+json", enc("[1]")).json).toEqual([1]);
  });

  it("returns text bodies as text", () => {
    expect(readOpenApiResponse(200, "text/plain", enc("héllo"))).toEqual({ status: 200, ok: true, kind: "text", text: "héllo", truncated: false });
    expect(readOpenApiResponse(204, null, new Uint8Array())).toEqual({ status: 204, ok: true, kind: "text", text: "", truncated: false });
  });

  it("passes 4xx and 5xx back with ok: false and the body", () => {
    expect(readOpenApiResponse(404, "application/json", enc('{"error":"nope"}'))).toMatchObject({ status: 404, ok: false, json: { error: "nope" } });
    expect(readOpenApiResponse(503, "text/html", enc("<p>down</p>"))).toMatchObject({ status: 503, ok: false, kind: "text" });
  });

  it("treats any 3xx as an error", () => {
    for (const s of [300, 301, 302, 303, 304, 307, 308, 399]) expect(callErr(() => readOpenApiResponse(s, "text/plain", enc(""))).code, String(s)).toBe("redirect");
  });

  it("refuses 1xx and out-of-range statuses", () => {
    for (const s of [100, 101, 99, 600, 200.5, Number.NaN]) expect(callErr(() => readOpenApiResponse(s, "text/plain", enc(""))).code, String(s)).toBe("bad_status");
  });

  it("refuses binary content types", () => {
    for (const t of ["image/png", "audio/mpeg", "video/mp4", "application/octet-stream", "application/pdf", "application/zip", "Application/PDF; x=1"]) {
      expect(callErr(() => readOpenApiResponse(200, t, enc("abc"))).code, t).toBe("binary_body");
    }
  });

  it("refuses bodies that aren't UTF-8 or carry a NUL, whatever the label", () => {
    expect(callErr(() => readOpenApiResponse(200, "text/plain", new Uint8Array([0xff, 0xfe, 0x00]))).code).toBe("binary_body");
    expect(callErr(() => readOpenApiResponse(200, null, new Uint8Array([0xc3, 0x28]))).code).toBe("binary_body");
    expect(callErr(() => readOpenApiResponse(200, "application/json", enc('{"a":"\u0000"}'))).code).toBe("binary_body");
  });

  it("cuts bodies over MCP_LIMITS.outputChars and marks them truncated, JSON included", () => {
    const max = MCP_LIMITS.outputChars;
    const t = readOpenApiResponse(200, "text/plain", enc("x".repeat(max + 10)));
    expect(t).toMatchObject({ kind: "text", truncated: true });
    expect(t.text.length).toBe(max);
    const j = readOpenApiResponse(200, "application/json", enc(JSON.stringify({ s: "y".repeat(max) })));
    expect(j).toMatchObject({ kind: "text", truncated: true });
    expect(j.json).toBeUndefined();
    expect(j.text.length).toBe(max);
  });

  it("doesn't split a surrogate pair when cutting", () => {
    const max = MCP_LIMITS.outputChars;
    const r = readOpenApiResponse(200, "text/plain", enc(`${"x".repeat(max - 1)}😀tail`));
    expect(r.text).toBe("x".repeat(max - 1));
  });

  it("returns JSON that doesn't parse as text, and sniffs JSON with no content type", () => {
    expect(readOpenApiResponse(200, "application/json", enc("{nope"))).toMatchObject({ kind: "text", text: "{nope" });
    expect(readOpenApiResponse(200, undefined, enc(' {"a":2}'))).toMatchObject({ kind: "json", json: { a: 2 } });
    expect(readOpenApiResponse(200, "text/plain", enc('{"a":2}')).kind).toBe("text");
  });
});

describe("diffOpenApiImport", () => {
  const op = (tool: string, over: Partial<OpenApiStoredOp> = {}): OpenApiStoredOp => ({
    tool, method: "GET", pathTemplate: `/${tool}`, params: [], blocked: { headers: [], query: [] }, ...over,
  });

  it("lists added ops, unticked with their method label", () => {
    const d = diffOpenApiImport([op("a")], [op("a"), op("b", { method: "GET" }), op("c", { method: "POST" })], ["a"]);
    expect(d.added).toEqual(["b", "c"]);
    expect(d.ops.filter((o) => o.change === "added")).toEqual([
      { tool: "b", change: "added", label: "read", ticked: false },
      { tool: "c", change: "added", label: "write", ticked: false },
    ]);
  });

  it("lists removed ops", () => {
    const d = diffOpenApiImport([op("a"), op("b")], [op("a")], ["a", "b"]);
    expect(d.removed).toEqual(["b"]);
    expect(d.ops.map((o) => o.tool)).toEqual(["a"]);
  });

  it("marks changed ops write and unticked, naming what changed", () => {
    const old = [op("m"), op("p"), op("q"), op("b"), op("h")];
    const d = diffOpenApiImport(old, [
      op("m", { method: "HEAD" }),
      op("p", { pathTemplate: "/other" }),
      op("q", { params: [{ name: "x", in: "query", required: false, schema: { type: "string" } }] }),
      op("b", { bodySchema: { type: "object" } }),
      op("h", { blocked: { headers: ["authorization"], query: [] } }),
    ], ["m", "p", "q", "b", "h"]);
    expect(d.changed).toEqual(["m", "p", "q", "b", "h"]);
    for (const o of d.ops) expect(o).toMatchObject({ change: "changed", label: "write", ticked: false });
    expect(d.ops.map((o) => o.fields)).toEqual([["method"], ["path"], ["params"], ["body"], ["blocked"]]);
  });

  it("keeps an unchanged op's label and tick, ignoring key and param order", () => {
    const params = [
      { name: "a", in: "query" as const, required: false, schema: { type: "string", format: "x" } },
      { name: "b", in: "header" as const, required: true, schema: {} },
    ];
    const reordered = [{ ...params[1]! }, { ...params[0]!, schema: { format: "x", type: "string" } }];
    const d = diffOpenApiImport([op("g", { params }), op("u")], [op("g", { params: reordered }), op("u")], ["g"]);
    expect(d.unchanged).toEqual(["g", "u"]);
    expect(d.ops).toEqual([
      { tool: "g", change: "unchanged", label: "read", ticked: true },
      { tool: "u", change: "unchanged", label: "read", ticked: false },
    ]);
  });

  it("never keeps an unsupported op ticked", () => {
    const d = diffOpenApiImport([op("x")], [{ ...op("x"), unsupported: "cyclic" } as OpenApiStoredOp], ["x"]);
    expect(d.ops[0]).toMatchObject({ change: "unchanged", ticked: false });
  });
});
