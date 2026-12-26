// #1364 slice 5, part 1: the OpenAPI-to-MCP adapter (docs/design/agent-skills-mcp.md §10.3, §10.5) and its strict YAML reader.
// One test per refusal, plus read/write labels and the call builder. Author: [automapal-orcie-be-4].
import { describe, expect, it } from "vitest";
import {
  buildOpenApiCall, OpenApiCallError, OpenApiError, openApiLabel, parseOpenApi, pickOperations, type OpenApiStoredOp,
} from "../../src/domain/mcp-openapi.js";
import { parseYaml, YamlError } from "../../src/domain/openapi-yaml.js";

const BASE = "https://api.example.com/v1";

function spec(paths: Record<string, unknown>, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ openapi: "3.0.3", info: { title: "Pets" }, servers: [{ url: BASE }], paths, ...extra });
}

const PETS = spec({
  "/pets/{id}": {
    parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
    get: {
      operationId: "getPet",
      parameters: [
        { name: "Authorization", in: "header", schema: { type: "string" } },
        { name: "X-Trace", in: "header", schema: { type: "string" } },
        { name: "verbose", in: "query", schema: { type: "boolean" } },
      ],
    },
    head: { operationId: "headPet" },
    delete: { operationId: "deletePet" },
  },
  "/pets": {
    post: {
      operationId: "createPet",
      requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/Pet" } } } },
    },
  },
}, { components: { schemas: { Pet: { type: "object", properties: { name: { type: "string" } } } } } });

function op(parsed: ReturnType<typeof parseOpenApi>, tool: string) {
  const o = parsed.operations.find((x) => x.tool === tool);
  if (!o) throw new Error(`no ${tool}`);
  return o;
}

function callErr(fn: () => unknown): OpenApiCallError {
  try { fn(); } catch (e) { if (e instanceof OpenApiCallError) return e; throw e; }
  throw new Error("expected an OpenApiCallError");
}

function parseErr(fn: () => unknown): OpenApiError {
  try { fn(); } catch (e) { if (e instanceof OpenApiError) return e; throw e; }
  throw new Error("expected an OpenApiError");
}

describe("parseOpenApi", () => {
  it("labels GET and HEAD read, every other method write", () => {
    const p = parseOpenApi(PETS);
    expect(op(p, "getPet").label).toBe("read");
    expect(op(p, "headPet").label).toBe("read");
    expect(op(p, "deletePet").label).toBe("write");
    expect(op(p, "createPet").label).toBe("write");
    for (const m of ["PUT", "PATCH", "OPTIONS", "TRACE"]) expect(openApiLabel(m)).toBe("write");
    expect(p.servers).toEqual([{ url: BASE, usable: true }]);
    expect(p.specHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("builds inputSchema from path, query and header params and the JSON body (refs inlined)", () => {
    const p = parseOpenApi(PETS);
    expect(op(p, "getPet").inputSchema).toEqual({
      type: "object",
      properties: { id: { type: "string" }, "X-Trace": { type: "string" }, verbose: { type: "boolean" } },
      required: ["id"],
      additionalProperties: false,
    });
    expect(op(p, "createPet").inputSchema).toMatchObject({ properties: { body: { type: "object", properties: { name: { type: "string" } } } }, required: ["body"] });
  });

  it("drops Authorization from inputSchema and lists it", () => {
    const g = op(parseOpenApi(PETS), "getPet");
    expect(Object.keys(g.inputSchema.properties as object)).not.toContain("Authorization");
    expect(g.dropped).toContainEqual({ name: "Authorization", in: "header", reason: "the agent may not set this header" });
    expect(g.blocked.headers).toContain("authorization");
  });

  it("drops Cookie, Host, Proxy-*, securitySchemes headers and the connector's auth header", () => {
    const p = parseOpenApi(spec({
      "/x": { get: { operationId: "x", parameters: ["Cookie", "Host", "Proxy-Foo", "X-Api-Key", "X-Conn-Auth", "x-ok"].map((name) => ({ name, in: "header", schema: { type: "string" } })) } },
    }, { components: { securitySchemes: { key: { type: "apiKey", in: "header", name: "X-Api-Key" } } } }), { authHeader: "x-conn-auth" });
    const x = op(p, "x");
    expect(Object.keys(x.inputSchema.properties as object)).toEqual(["x-ok"]);
    expect(x.dropped.map((d) => d.name)).toEqual(["Cookie", "Host", "Proxy-Foo", "X-Api-Key", "X-Conn-Auth"]);
  });

  it("refuses an external $ref", () => {
    for (const ref of ["other.yaml#/Pet", "https://evil.example/s.json", "./s.json"]) {
      const s = spec({ "/x": { get: { operationId: "x", responses: { 200: { content: { "application/json": { schema: { $ref: ref } } } } } } } });
      expect(parseErr(() => parseOpenApi(s)).code).toBe("external_ref");
    }
  });

  it("refuses a $ref that doesn't resolve", () => {
    const s = spec({ "/x": { get: { operationId: "x", parameters: [{ $ref: "#/components/parameters/nope" }] } } });
    expect(parseErr(() => parseOpenApi(s)).code).toBe("bad_ref");
  });

  it("marks a cyclic schema unsupported and won't pick it", () => {
    const s = spec({ "/x": { post: { operationId: "x", requestBody: { content: { "application/json": { schema: { $ref: "#/components/schemas/Node" } } } } } } },
      { components: { schemas: { Node: { type: "object", properties: { next: { $ref: "#/components/schemas/Node" } } } } } });
    const p = parseOpenApi(s);
    expect(op(p, "x").unsupported).toMatch(/deeper than 8/);
    expect(parseErr(() => pickOperations(p, ["x"])).code).toBe("unsupported_operation");
  });

  // #1364 §10.4 row 10 [automapal-orcie-be-2]: a chain of top-level refs one past the limit, and an input schema past 32 KB.
  it("marks an operation unsupported when a parameter's $ref chain is longer than 8 or its input schema is over 32 KB", () => {
    const chain: Record<string, unknown> = { P9: { name: "q", in: "query", schema: { type: "string" } } };
    for (let k = 0; k < 9; k++) chain[`P${k}`] = { $ref: `#/components/parameters/P${k + 1}` };
    const deep = parseOpenApi(spec({ "/x": { get: { operationId: "x", parameters: [{ $ref: "#/components/parameters/P0" }] } } }, { components: { parameters: chain } }));
    expect(op(deep, "x").unsupported).toMatch(/deeper than 8/);
    const big = { type: "object", properties: { note: { type: "string", description: "d".repeat(33 * 1024) } } };
    const p = parseOpenApi(spec({ "/x": { post: { operationId: "x", requestBody: { content: { "application/json": { schema: big } } } } } }));
    expect(op(p, "x").unsupported).toMatch(/over 32 KB/);
  });

  it("refuses non-OpenAPI-3, oversize and too-many-operations files", () => {
    expect(parseErr(() => parseOpenApi(JSON.stringify({ swagger: "2.0" }))).code).toBe("not_openapi");
    expect(parseErr(() => parseOpenApi("{ nope")).code).toBe("bad_syntax");
    expect(parseErr(() => parseOpenApi(" ".repeat(2 * 1024 * 1024 + 1))).code).toBe("too_large");
    const many: Record<string, unknown> = {};
    for (let i = 0; i < 501; i++) many[`/p${i}`] = { get: {} };
    expect(parseErr(() => parseOpenApi(spec(many))).code).toBe("too_many_operations");
  });

  it("marks undeclared path params and non-JSON bodies unsupported", () => {
    const p = parseOpenApi(spec({
      "/a/{id}": { get: { operationId: "a" } },
      "/b": { post: { operationId: "b", requestBody: { content: { "application/xml": {} } } } },
    }));
    expect(op(p, "a").unsupported).toMatch(/isn't declared/);
    expect(op(p, "b").unsupported).toMatch(/isn't JSON/);
  });

  it("names tools by operationId, else a slug, de-duplicated", () => {
    const p = parseOpenApi(spec({ "/a/b": { get: {}, post: { operationId: "bad name!" } }, "/a-b": { get: {} } }));
    expect(p.operations.map((o) => o.tool)).toEqual(["get_a_b", "post_a_b", "get_a-b"]);
  });

  it("refuses servers that aren't https or carry credentials", () => {
    const p = parseOpenApi(JSON.stringify({ openapi: "3.1.0", info: {}, paths: {}, servers: [{ url: "http://a.example" }, { url: "https://u:p@a.example" }, { url: "https://{h}.example", variables: { h: { default: "eu" } } }] }));
    expect(p.servers.map((s) => s.usable)).toEqual([false, false, true]);
    expect(p.servers[2]!.url).toBe("https://eu.example");
  });

  it("reads YAML the same as JSON", () => {
    const yaml = `openapi: 3.0.3
info:
  title: Pets  # a comment
servers:
  - url: ${BASE}
paths:
  /pets/{id}:
    get:
      operationId: getPet
      description: >
        Fetch one
        pet.
      parameters:
        - name: id
          in: path
          required: true
          schema: { type: string }
`;
    const p = parseOpenApi(yaml);
    expect(p.title).toBe("Pets");
    expect(op(p, "getPet").description).toBe("Fetch one pet.\n");
    expect(op(p, "getPet").inputSchema).toEqual({ type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false });
  });

  it("refuses YAML anchors and aliases", () => {
    const e = parseErr(() => parseOpenApi("openapi: 3.0.3\nx: &a [1]\ny: *a\n"));
    expect(e.code).toBe("yaml_unsupported");
    expect(e.message).toMatch(/upload the file as JSON/);
  });
});

describe("parseYaml", () => {
  it("refuses anchors, aliases, tags, merge keys, directives, a second document and duplicate keys", () => {
    for (const src of ["a: &x 1", "a: *x", "a: !!str 1", "<<: {a: 1}", "%YAML 1.2\n---\na: 1", "a: 1\n---\nb: 2", "a: 1\na: 2", "a: [*x]", "\ta: 1"]) {
      expect(() => parseYaml(src), src).toThrow(YamlError);
    }
  });

  // #1364 §10.4 row 10 [automapal-orcie-be-2]: an anchor or alias as a flow mapping key reaches the scalar reader's own check.
  it("refuses an anchor or alias used as a flow mapping key", () => {
    for (const src of ["a: {*x: 1}", "a: {&x b: 1}", "a: [1, {*x: 2}]"]) expect(() => parseYaml(src), src).toThrow(/anchors, aliases and tags/);
  });

  it("reads mappings, sequences, flow values, quoting and block scalars", () => {
    expect(parseYaml(`a: 1
b: "x\\ty"
c: 'it''s'
d:
  - - 1
    - 2
  - k: v
e: [1, {f: null}]
g: |
  one
  two
h: ~
i: "#not a comment"
`)).toEqual({ a: 1, b: "x\ty", c: "it's", d: [[1, 2], { k: "v" }], e: [1, { f: null }], g: "one\ntwo\n", h: null, i: "#not a comment" });
  });
});

describe("buildOpenApiCall", () => {
  const parsed = parseOpenApi(PETS);
  const ops = pickOperations(parsed, ["getPet", "createPet", "deletePet"]);
  const get = ops[0]!;
  const create = ops[1]!;

  it("builds the request from the args", () => {
    expect(buildOpenApiCall(get, BASE, { id: "a b", verbose: true, "X-Trace": "t1" })).toEqual({
      method: "GET", url: `${BASE}/pets/a%20b?verbose=true`, headers: { "X-Trace": "t1" },
    });
    expect(buildOpenApiCall(create, BASE, { body: { name: "Rex" } })).toEqual({
      method: "POST", url: `${BASE}/pets`, headers: { "Content-Type": "application/json" }, body: '{"name":"Rex"}',
    });
  });

  it("refuses Authorization and other reserved headers at call time", () => {
    for (const h of ["Authorization", "authorization", "Cookie", "Host", "Proxy-Authorization", "Proxy-Foo"]) {
      expect(callErr(() => buildOpenApiCall(get, BASE, { id: "1", [h]: "x" })).code, h).toBe("header_not_allowed");
    }
    expect(callErr(() => buildOpenApiCall(get, BASE, { id: "1", "X-Conn": "x" }, { authHeader: "X-Conn" })).code).toBe("header_not_allowed");
  });

  it("refuses a reserved header even if a stored op lists it as a param", () => {
    const forged: OpenApiStoredOp = { ...get, params: [...get.params, { name: "Authorization", in: "header", required: false, schema: {} }] };
    expect(callErr(() => buildOpenApiCall(forged, BASE, { id: "1", Authorization: "Bearer x" })).code).toBe("header_not_allowed");
  });

  it("refuses .. in a path param", () => {
    for (const id of ["..", "a..b", ".", "%2E%2E", "%252e%252e"]) {
      expect(callErr(() => buildOpenApiCall(get, BASE, { id })).message, id).toMatch(/\.\."? isn't allowed/);
    }
  });

  it("refuses encoded path separators in a path param", () => {
    for (const id of ["a/b", "a\\b", "a%2Fb", "a%2fb", "a%5Cb", "a%252Fb"]) {
      expect(callErr(() => buildOpenApiCall(get, BASE, { id })).message, id).toMatch(/path separators/);
    }
    expect(callErr(() => buildOpenApiCall(get, BASE, { id: "%E0%A4%A" })).message).toMatch(/percent-encoding|path separators/);
  });

  it("refuses CR and LF in header values", () => {
    for (const v of ["a\r\nX-Evil: 1", "a\nb", "a\rb", "a\0b"]) {
      expect(callErr(() => buildOpenApiCall(get, BASE, { id: "1", "X-Trace": v })).message).toMatch(/CR, LF and NUL/);
    }
  });

  it("refuses unknown and missing args, objects in query and a non-https base", () => {
    expect(callErr(() => buildOpenApiCall(get, BASE, { id: "1", nope: 1 })).code).toBe("unknown_argument");
    expect(callErr(() => buildOpenApiCall(get, BASE, {})).code).toBe("missing_argument");
    expect(callErr(() => buildOpenApiCall(create, BASE, {})).code).toBe("missing_argument");
    expect(callErr(() => buildOpenApiCall(get, BASE, { id: "1", verbose: { a: 1 } })).code).toBe("bad_argument");
    expect(callErr(() => buildOpenApiCall(get, "http://api.example.com", { id: "1" })).code).toBe("bad_base_url");
  });

  it("refuses a query API key the spec's securitySchemes name", () => {
    const p = parseOpenApi(spec({ "/x": { get: { operationId: "x", parameters: [{ name: "api_key", in: "query", schema: { type: "string" } }] } } },
      { components: { securitySchemes: { k: { type: "apiKey", in: "query", name: "api_key" } } } }));
    expect(p.queryApiKeys).toEqual(["api_key"]);
    const [x] = pickOperations(p, ["x"]);
    expect(callErr(() => buildOpenApiCall(x!, BASE, { api_key: "s" })).code).toBe("param_not_allowed");
  });

  it("pickOperations refuses unknown ops and more than 100", () => {
    expect(parseErr(() => pickOperations(parsed, ["nope"])).code).toBe("unknown_operation");
    expect(parseErr(() => pickOperations(parsed, Array.from({ length: 101 }, () => "getPet"))).code).toBe("too_many_picked");
  });

  // #1364 §10.4 row 2 [automapal-orcie-be-2]: a path param is one encoded segment, so "?" and "#" can't add a query or fragment.
  it("encodes ?, # and & in a path param so they stay in the one segment", () => {
    expect(buildOpenApiCall(get, BASE, { id: "a?admin=1#x&y" }).url).toBe(`${BASE}/pets/a%3Fadmin%3D1%23x%26y`);
  });

  // #1364 §10.4 row 2 [automapal-orcie-be-2]: whatever the stored op's path says, the call never leaves the pinned base URL.
  it("refuses a stored op whose path would leave the base URL", () => {
    for (const pathTemplate of ["/../admin", "/pets/../../admin/{id}", "/%2e%2e/admin"]) {
      const forged: OpenApiStoredOp = { ...get, pathTemplate };
      expect(callErr(() => buildOpenApiCall(forged, BASE, { id: "1" })).message, pathTemplate).toMatch(/leave the connector's base URL/);
    }
  });

  // #1364 §10.4 row 3 [automapal-orcie-be-2]: a cookie param is never the agent's to set: dropped from the schema, the op still usable;
  // a required one makes the op unsupported.
  it("drops an optional cookie param and refuses an op that needs one", () => {
    const p = parseOpenApi(spec({
      "/a": { get: { operationId: "a", parameters: [{ name: "session", in: "cookie", schema: { type: "string" } }] } },
      "/b": { get: { operationId: "b", parameters: [{ name: "session", in: "cookie", required: true, schema: { type: "string" } }] } },
    }));
    const a = p.operations.find((o) => o.tool === "a")!;
    expect(a.unsupported).toBeUndefined();
    expect(a.dropped).toEqual([{ name: "session", in: "cookie", reason: "cookie params aren't supported" }]);
    expect(Object.keys((a.inputSchema.properties ?? {}) as object)).toEqual([]);
    expect(pickOperations(p, ["a"])).toHaveLength(1);
    expect(p.operations.find((o) => o.tool === "b")!.unsupported).toMatch(/required cookie param "session"/);
  });
});
