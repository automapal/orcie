// #1364 slice 5, part 1 (docs/design/agent-skills-mcp.md §10.3, §10.5): the OpenAPI-to-MCP adapter. Author: [automapal-orcie-be-4].
//
// A pure module: no route, no table, no network. `parseOpenApi` turns an OpenAPI 3.x file (JSON or YAML) into the operation
// list the owner picks from, `pickOperations` keeps the ticked ones in the stored shape (`mcp_connectors.openapi.ops`), and
// `buildOpenApiCall` turns one tool call's args into the HTTP request. Sending it (10.1 client rules, private-address guard,
// no redirects) is the connector code's job (slice 3).
//
// What it refuses, and why:
// - `$ref` outside the document (`external_ref`): a spec must not make the server fetch other files.
// - ref chains deeper than 8 and specs that expand past a node budget: the operation is listed but can't be picked.
// - header params the agent may not set (Authorization, Proxy-Authorization, Cookie, Host, Proxy-*, securitySchemes headers,
//   the connector's own auth header): dropped from inputSchema at parse time, refused again at call time.
// - path param values with `..`, `/`, `\` or their percent-encoded forms, so a call can't leave the pinned base path.
// - header values with CR, LF or NUL (header injection).

import { createHash } from "node:crypto";
import { CONNECTOR_TOOL, TOOL_NAME_MAX } from "./activity.js";
import { MCP_LIMITS } from "./mcp-connectors.js";
import { parseYaml, YamlError } from "./openapi-yaml.js";

export const OPENAPI_LIMITS = { specBytes: 2 * 1024 * 1024, operations: 500, picked: 100, refDepth: 8, nesting: 64, expandNodes: 50_000 } as const;

export type OpenApiErrorCode =
  | "too_large" | "bad_syntax" | "yaml_unsupported" | "not_openapi" | "external_ref" | "bad_ref" | "too_many_operations" | "too_deep"
  | "too_many_picked" | "unknown_operation" | "unsupported_operation";

export class OpenApiError extends Error {
  constructor(readonly code: OpenApiErrorCode, message: string) {
    super(message);
    this.name = "OpenApiError";
  }
}

export type OpenApiCallErrorCode = "header_not_allowed" | "param_not_allowed" | "unknown_argument" | "missing_argument" | "bad_argument" | "bad_base_url"
  | "redirect" | "bad_status" | "binary_body";

export class OpenApiCallError extends Error {
  constructor(readonly code: OpenApiCallErrorCode, message: string) {
    super(message);
    this.name = "OpenApiCallError";
  }
}

export type OpenApiLabel = "read" | "write";
export type OpenApiMethod = "GET" | "PUT" | "POST" | "DELETE" | "OPTIONS" | "HEAD" | "PATCH" | "TRACE";
const METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"] as const;

/** GET and HEAD read; every other method writes (an owner can't be told a DELETE is harmless by the spec). */
export function openApiLabel(method: string): OpenApiLabel {
  const m = method.toUpperCase();
  return m === "GET" || m === "HEAD" ? "read" : "write";
}

export interface OpenApiParam {
  readonly name: string;
  readonly in: "path" | "query" | "header";
  readonly required: boolean;
  readonly schema: unknown;
}

/** One operation as `mcp_connectors.openapi.ops` stores it: enough to build a call without the spec. */
export interface OpenApiStoredOp {
  readonly tool: string;
  readonly method: OpenApiMethod;
  readonly pathTemplate: string;
  readonly params: readonly OpenApiParam[];
  readonly bodySchema?: unknown;
  readonly bodyRequired?: boolean;
  /** Lower-cased header names and query names that were dropped and must be refused at call time. */
  readonly blocked: { readonly headers: readonly string[]; readonly query: readonly string[] };
}

export interface OpenApiDropped { readonly name: string; readonly in: string; readonly reason: string }

export interface OpenApiOperation extends OpenApiStoredOp {
  readonly label: OpenApiLabel;
  readonly description?: string;
  readonly inputSchema: Record<string, unknown>;
  /** Params left out of inputSchema, shown in the pick list. */
  readonly dropped: readonly OpenApiDropped[];
  /** Set when the operation can be listed but not picked. */
  readonly unsupported?: string;
}

export interface OpenApiServer { readonly url: string; readonly usable: boolean; readonly reason?: string }

export interface OpenApiParsed {
  readonly version: string;
  readonly title: string;
  readonly specHash: string;
  readonly servers: readonly OpenApiServer[];
  readonly operations: readonly OpenApiOperation[];
  /** API keys sent in the query string (shown with a warning: they end up in the endpoint's logs). */
  readonly queryApiKeys: readonly string[];
}

export interface OpenApiOptions {
  /** The connector's own auth header (10.1), never agent-settable. */
  readonly authHeader?: string;
  /** Where the spec was fetched from, to resolve relative `servers[].url`. */
  readonly specUrl?: string;
}

const ALWAYS_RESERVED = new Set(["authorization", "proxy-authorization", "cookie", "host"]);
// Set by the HTTP client, not by the agent.
const TRANSPORT_HEADERS = new Set(["content-type", "accept", "content-length", "transfer-encoding", "connection", "upgrade", "te", "trailer", "keep-alive", "expect"]);
const HEADER_TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,64}$/;
const PARAM_NAME = /^[A-Za-z0-9_.-]{1,64}$/;

/** Whether the agent may never set this header: fixed list, any `Proxy-*`, or one of `extra` (lower-cased). */
export function reservedHeader(name: string, extra: ReadonlySet<string> = new Set()): boolean {
  const n = name.toLowerCase();
  return ALWAYS_RESERVED.has(n) || n.startsWith("proxy-") || extra.has(n);
}

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const cut = (s: unknown): string | undefined => (typeof s === "string" && s.trim() !== "" ? s.slice(0, MCP_LIMITS.descriptionMax) : undefined);

// ---------------------------------------------------------------------------------------------------------------- parse

export function parseOpenApi(text: string, opts: OpenApiOptions = {}): OpenApiParsed {
  if (Buffer.byteLength(text, "utf8") > OPENAPI_LIMITS.specBytes) throw new OpenApiError("too_large", "the spec is over 2 MB");
  const doc = readDoc(text);
  if (!isObj(doc)) throw new OpenApiError("not_openapi", "the file isn't an OpenAPI document");
  const version = typeof doc.openapi === "string" ? doc.openapi : "";
  if (!/^3\.\d+(\.\d+)?$/.test(version)) {
    throw new OpenApiError("not_openapi", typeof doc.swagger === "string" ? "Swagger 2.0 isn't supported: convert it to OpenAPI 3" : "only OpenAPI 3.0 and 3.1 are supported");
  }
  checkRefs(doc);
  const info = isObj(doc.info) ? doc.info : {};
  const resolver = new Resolver(doc);

  const extraHeaders = new Set<string>();
  const queryApiKeys: string[] = [];
  if (opts.authHeader) extraHeaders.add(opts.authHeader.toLowerCase());
  const schemes = isObj(doc.components) && isObj(doc.components.securitySchemes) ? doc.components.securitySchemes : {};
  for (const raw of Object.values(schemes)) {
    let s: unknown;
    try { s = resolver.resolve(raw); } catch { continue; }
    if (!isObj(s) || s.type !== "apiKey" || typeof s.name !== "string") continue;
    if (s.in === "header") extraHeaders.add(s.name.toLowerCase());
    else if (s.in === "query" && !queryApiKeys.includes(s.name)) queryApiKeys.push(s.name);
  }

  const operations: OpenApiOperation[] = [];
  const names = new Set<string>();
  const paths = isObj(doc.paths) ? doc.paths : {};
  for (const [pathTemplate, rawItem] of Object.entries(paths)) {
    let item: unknown;
    try { item = resolver.resolve(rawItem); } catch { item = undefined; }
    if (!isObj(item)) continue;
    for (const m of METHODS) {
      if (!isObj(item[m])) continue;
      if (operations.length >= OPENAPI_LIMITS.operations) throw new OpenApiError("too_many_operations", "the spec has more than 500 operations");
      operations.push(readOperation(resolver, pathTemplate, item, m, names, extraHeaders, queryApiKeys));
    }
  }

  return {
    version,
    title: cut(info.title) ?? "",
    specHash: createHash("sha256").update(text).digest("hex"),
    servers: readServers(doc.servers, opts.specUrl),
    operations,
    queryApiKeys,
  };
}

function readDoc(text: string): unknown {
  const t = text.replace(/^﻿/, "").trimStart();
  if (t.startsWith("{")) {
    try { return JSON.parse(t); } catch (e) { throw new OpenApiError("bad_syntax", `the JSON doesn't parse: ${(e as Error).message}`); }
  }
  try {
    return parseYaml(t);
  } catch (e) {
    if (!(e instanceof YamlError)) throw e;
    const unsupported = /aren't supported|isn't supported|aren't allowed|nested deeper/.test(e.message);
    throw new OpenApiError(unsupported ? "yaml_unsupported" : "bad_syntax", e.message);
  }
}

/** Every `$ref` in the document points inside it and resolves; nesting stays under the limit. */
function checkRefs(doc: unknown): void {
  const stack: Array<[unknown, number]> = [[doc, 0]];
  while (stack.length) {
    const [node, depth] = stack.pop()!;
    if (typeof node !== "object" || node === null) continue;
    if (depth > OPENAPI_LIMITS.nesting) throw new OpenApiError("too_deep", `the spec is nested deeper than ${OPENAPI_LIMITS.nesting} levels`);
    if (!Array.isArray(node)) {
      const ref = (node as Record<string, unknown>).$ref;
      if (typeof ref === "string") {
        if (!ref.startsWith("#")) throw new OpenApiError("external_ref", `external $ref isn't supported: ${ref.slice(0, 200)}`);
        if (pointer(doc, ref) === undefined) throw new OpenApiError("bad_ref", `$ref doesn't resolve: ${ref.slice(0, 200)}`);
      }
    }
    for (const v of Object.values(node)) stack.push([v, depth + 1]);
  }
}

/** The value a local `#/a/b` ref points at, or undefined. */
function pointer(doc: unknown, ref: string): unknown {
  let frag: string;
  try { frag = decodeURIComponent(ref.slice(1)); } catch { return undefined; }
  if (frag === "") return doc;
  if (!frag.startsWith("/")) return undefined;
  let cur: unknown = doc;
  for (const part of frag.slice(1).split("/")) {
    const key = part.replace(/~1/g, "/").replace(/~0/g, "~");
    if (typeof cur !== "object" || cur === null || !Object.prototype.hasOwnProperty.call(cur, key)) return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}

class RefTooDeep extends Error {}

/** Inlines local refs. A chain of more than 8 nested refs (a cycle, in practice) or an expansion past the budget throws. */
class Resolver {
  private budget = 0;
  constructor(private readonly doc: unknown) {}

  /** Starts a fresh expansion budget (one per operation). */
  reset(): void { this.budget = OPENAPI_LIMITS.expandNodes; }

  /** Follows a top-level ref only (for path items, params, bodies, schemes). */
  resolve(node: unknown): unknown {
    let cur = node;
    for (let hops = 0; isObj(cur) && typeof cur.$ref === "string"; hops++) {
      if (hops >= OPENAPI_LIMITS.refDepth) throw new RefTooDeep();
      cur = pointer(this.doc, cur.$ref);
    }
    return cur;
  }

  /** A deep copy with every ref inlined (schemas). Sibling keys next to `$ref` are kept (3.1 allows them). */
  inline(node: unknown, refs = 0): Json {
    if (--this.budget < 0) throw new RefTooDeep();
    if (Array.isArray(node)) return node.map((v) => this.inline(v, refs));
    if (!isObj(node)) return node as Json;
    if (typeof node.$ref === "string") {
      if (refs >= OPENAPI_LIMITS.refDepth) throw new RefTooDeep();
      const target = this.inline(pointer(this.doc, node.$ref), refs + 1);
      const { $ref: _ref, ...rest } = node;
      if (Object.keys(rest).length === 0 || !isObj(target)) return target;
      return { ...target, ...(this.inline(rest, refs) as Record<string, Json>) };
    }
    const out: Record<string, Json> = {};
    for (const [k, v] of Object.entries(node)) Object.defineProperty(out, k, { value: this.inline(v, refs), enumerable: true, writable: true, configurable: true });
    return out;
  }
}

function readOperation(
  resolver: Resolver, pathTemplate: string, item: Record<string, unknown>, m: (typeof METHODS)[number],
  names: Set<string>, extraHeaders: ReadonlySet<string>, queryApiKeys: readonly string[],
): OpenApiOperation {
  const op = item[m] as Record<string, unknown>;
  const method = m.toUpperCase() as OpenApiMethod;
  const tool = toolName(op.operationId, m, pathTemplate, names);
  const description = cut(op.summary) ?? cut(op.description);
  const dropped: OpenApiDropped[] = [];
  const blockedHeaders = new Set<string>();
  const blockedQuery = new Set<string>();
  const params: OpenApiParam[] = [];
  let unsupported: string | undefined;
  const refuse = (why: string) => { unsupported ??= why; };
  resolver.reset();

  let bodySchema: unknown;
  let bodyRequired = false;
  try {
    // Path-level params first, then operation-level ones replace any with the same name and location.
    const merged = new Map<string, Record<string, unknown>>();
    for (const list of [item.parameters, op.parameters]) {
      if (!Array.isArray(list)) continue;
      for (const raw of list) {
        const p = resolver.resolve(raw);
        if (!isObj(p) || typeof p.name !== "string" || typeof p.in !== "string") { refuse("a parameter has no name or location"); continue; }
        merged.set(`${p.in}\u0000${p.in === "header" ? p.name.toLowerCase() : p.name}`, p);
      }
    }
    const seen = new Set<string>();
    for (const p of merged.values()) {
      const name = p.name as string;
      const where = p.in as string;
      const required = where === "path" || p.required === true;
      const drop = (reason: string) => {
        dropped.push({ name, in: where, reason });
        if (where === "header") blockedHeaders.add(name.toLowerCase());
        if (where === "query") blockedQuery.add(name);
        if (required && reason !== "set by the connector") refuse(`required ${where} param "${name}" isn't supported (${reason})`);
      };
      if (where === "cookie") { drop("cookie params aren't supported"); continue; }
      if (where !== "path" && where !== "query" && where !== "header") { refuse(`unknown parameter location "${where}"`); continue; }
      if (where === "header") {
        if (reservedHeader(name, extraHeaders)) { dropped.push({ name, in: where, reason: "the agent may not set this header" }); blockedHeaders.add(name.toLowerCase()); continue; }
        if (TRANSPORT_HEADERS.has(name.toLowerCase())) { dropped.push({ name, in: where, reason: "set by the connector" }); blockedHeaders.add(name.toLowerCase()); continue; }
        if (!HEADER_TOKEN.test(name)) { drop("not a valid header name"); continue; }
      }
      if (where === "query" && queryApiKeys.includes(name)) { dropped.push({ name, in: where, reason: "set by the connector" }); blockedQuery.add(name); continue; }
      if (!PARAM_NAME.test(name)) { drop("the name has characters a tool argument can't have"); continue; }
      if (p.schema === undefined && p.content !== undefined) { drop("content-encoded params aren't supported"); continue; }
      if (seen.has(name)) { refuse(`two parameters are named "${name}"`); continue; }
      seen.add(name);
      const schema = isObj(p.schema) ? resolver.inline(p.schema) : {};
      const desc = cut(p.description);
      params.push({ name, in: where, required, schema: desc && isObj(schema) ? { ...schema, description: desc } : schema });
    }

    if (op.requestBody !== undefined) {
      const rb = resolver.resolve(op.requestBody);
      const content = isObj(rb) && isObj(rb.content) ? rb.content : {};
      const json = Object.keys(content).find((t) => { const base = t.split(";")[0]!.trim().toLowerCase(); return base === "application/json" || base.endsWith("+json"); });
      if (json === undefined) refuse("the request body isn't JSON");
      else {
        const media = resolver.resolve(content[json]);
        bodySchema = isObj(media) && isObj(media.schema) ? resolver.inline(media.schema) : {};
        bodyRequired = isObj(rb) && rb.required === true;
        if (seen.has("body")) refuse('a parameter is named "body" and the operation has a request body');
      }
    }
  } catch (e) {
    if (!(e instanceof RefTooDeep)) throw e;
    refuse(`$ref nesting is deeper than ${OPENAPI_LIMITS.refDepth} or expands too far`);
  }

  const templateProblem = checkTemplate(pathTemplate, params);
  if (templateProblem) refuse(templateProblem);

  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const p of params) {
    properties[p.name] = p.schema;
    if (p.required) required.push(p.name);
  }
  if (bodySchema !== undefined) {
    properties.body = bodySchema;
    if (bodyRequired) required.push("body");
  }
  const inputSchema: Record<string, unknown> = { type: "object", properties, ...(required.length ? { required } : {}), additionalProperties: false };
  if (Buffer.byteLength(JSON.stringify(inputSchema), "utf8") > MCP_LIMITS.schemaBytes) refuse("the input schema is over 32 KB");

  return {
    tool, method, pathTemplate, params,
    ...(bodySchema !== undefined ? { bodySchema, bodyRequired } : {}),
    blocked: { headers: [...blockedHeaders], query: [...blockedQuery] },
    label: openApiLabel(method),
    ...(description ? { description } : {}),
    inputSchema, dropped,
    ...(unsupported ? { unsupported } : {}),
  };
}

/** The path template is a plain absolute path and its `{name}` params match the declared path params exactly. */
function checkTemplate(t: string, params: readonly OpenApiParam[]): string | undefined {
  if (!/^\/[^?#\s]*$/.test(t)) return "the path isn't a plain absolute path";
  const inTemplate = new Set<string>();
  const rest = t.replace(/\{([^{}/]+)\}/g, (_m, name: string) => { inTemplate.add(name); return "x"; });
  if (/[{}]/.test(rest)) return "the path template has unbalanced braces";
  if (rest.split("/").some((seg) => seg === "." || seg === "..")) return "the path has a dot segment";
  const declared = new Set(params.filter((p) => p.in === "path").map((p) => p.name));
  for (const n of inTemplate) if (!declared.has(n)) return `path param "${n}" isn't declared`;
  for (const n of declared) if (!inTemplate.has(n)) return `path param "${n}" isn't in the path`;
  return undefined;
}

/** `operationId` if it's a valid tool name, else `<method>_<path>` slugged; repeats get `_2`, `_3`… */
function toolName(operationId: unknown, method: string, path: string, taken: Set<string>): string {
  let base = typeof operationId === "string" && CONNECTOR_TOOL.test(operationId) ? operationId : `${method}_${path}`.replace(/[^A-Za-z0-9_-]+/g, "_").replace(/_+/g, "_").replace(/^_+|_+$/g, "");
  base = base.slice(0, TOOL_NAME_MAX) || method;
  let name = base;
  for (let n = 2; taken.has(name); n++) name = `${base.slice(0, TOOL_NAME_MAX - String(n).length - 1)}_${n}`;
  taken.add(name);
  return name;
}

function readServers(raw: unknown, specUrl: string | undefined): OpenApiServer[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 50).map((s): OpenApiServer => {
    if (!isObj(s) || typeof s.url !== "string") return { url: "", usable: false, reason: "no url" };
    const vars = isObj(s.variables) ? s.variables : {};
    const filled = s.url.replace(/\{([^{}]+)\}/g, (m, name: string) => {
      const v = vars[name];
      return isObj(v) && typeof v.default === "string" ? v.default : m;
    });
    const why = baseUrlProblem(filled, specUrl);
    return why ? { url: filled, usable: false, reason: why } : { url: normalBase(new URL(filled, specUrl)), usable: true };
  });
}

function baseUrlProblem(url: string, specUrl?: string): string | undefined {
  if (/[{}]/.test(url)) return "a server variable has no default";
  let u: URL;
  try { u = new URL(url, specUrl); } catch { return specUrl ? "not a URL" : "a relative URL needs the spec's own URL"; }
  if (u.protocol !== "https:") return "only https servers are allowed";
  if (u.username || u.password) return "credentials in the URL aren't allowed";
  if (u.search || u.hash || url.includes("?") || url.includes("#")) return "a query or fragment in the server URL isn't allowed";
  return undefined;
}

const normalBase = (u: URL): string => `${u.origin}${u.pathname.replace(/\/+$/, "")}`;

/** The ticked operations in stored shape. Throws on an unknown, unsupported or repeated tool, or more than 100. */
export function pickOperations(parsed: OpenApiParsed, tools: readonly string[]): OpenApiStoredOp[] {
  if (tools.length > OPENAPI_LIMITS.picked) throw new OpenApiError("too_many_picked", `at most ${OPENAPI_LIMITS.picked} operations can be picked`);
  const byTool = new Map(parsed.operations.map((o) => [o.tool, o]));
  const out: OpenApiStoredOp[] = [];
  const seen = new Set<string>();
  for (const t of tools) {
    const o = byTool.get(t);
    if (!o) throw new OpenApiError("unknown_operation", `no operation "${t}" in the spec`);
    if (o.unsupported) throw new OpenApiError("unsupported_operation", `"${t}" can't be imported: ${o.unsupported}`);
    if (seen.has(t)) continue;
    seen.add(t);
    out.push({
      tool: o.tool, method: o.method, pathTemplate: o.pathTemplate, params: o.params,
      ...(o.bodySchema !== undefined ? { bodySchema: o.bodySchema, bodyRequired: o.bodyRequired ?? false } : {}),
      blocked: o.blocked,
    });
  }
  return out;
}

// ----------------------------------------------------------------------------------------------------------------- call

export interface OpenApiRequest {
  readonly method: OpenApiMethod;
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body?: string;
}

export interface OpenApiCallOptions {
  /** The connector's own auth header, refused as an argument even if a stored op predates it. */
  readonly authHeader?: string;
}

/** Builds the HTTP request for one call. Throws `OpenApiCallError` for anything the agent may not send. */
export function buildOpenApiCall(op: OpenApiStoredOp, baseUrl: string, args: unknown, opts: OpenApiCallOptions = {}): OpenApiRequest {
  if (args !== undefined && args !== null && !isObj(args)) throw new OpenApiCallError("bad_argument", "arguments must be an object");
  const a = (args ?? {}) as Record<string, unknown>;
  const extra = new Set(op.blocked.headers);
  if (opts.authHeader) extra.add(opts.authHeader.toLowerCase());

  const base = checkedBase(baseUrl);
  const byName = new Map(op.params.map((p) => [p.name, p]));
  const hasBody = op.bodySchema !== undefined;
  for (const key of Object.keys(a)) {
    if (byName.has(key) || (hasBody && key === "body")) {
      const p = byName.get(key);
      if (p?.in === "header" && (reservedHeader(key, extra) || TRANSPORT_HEADERS.has(key.toLowerCase()))) throw new OpenApiCallError("header_not_allowed", `header not allowed: ${key}`);
      continue;
    }
    if (reservedHeader(key, extra) || TRANSPORT_HEADERS.has(key.toLowerCase())) throw new OpenApiCallError("header_not_allowed", `header not allowed: ${key}`);
    if (op.blocked.query.includes(key)) throw new OpenApiCallError("param_not_allowed", `param not allowed: ${key}`);
    throw new OpenApiCallError("unknown_argument", `unknown argument: ${key.slice(0, 64)}`);
  }
  for (const p of op.params) if (p.required && a[p.name] === undefined) throw new OpenApiCallError("missing_argument", `missing argument: ${p.name}`);
  if (op.bodyRequired && a.body === undefined) throw new OpenApiCallError("missing_argument", "missing argument: body");

  const path = op.pathTemplate.replace(/\{([^{}/]+)\}/g, (_m, name: string) => pathSegment(name, a[name]));
  const query = new URLSearchParams();
  const headers: Record<string, string> = {};
  for (const p of op.params) {
    const v = a[p.name];
    if (v === undefined || v === null) continue;
    if (p.in === "query") {
      for (const one of Array.isArray(v) ? v : [v]) query.append(p.name, primitive(p.name, one));
    } else if (p.in === "header") {
      const value = Array.isArray(v) ? v.map((x) => primitive(p.name, x)).join(",") : primitive(p.name, v);
      if (/[\r\n\0]/.test(value)) throw new OpenApiCallError("bad_argument", `header ${p.name}: CR, LF and NUL aren't allowed in a header value`);
      headers[p.name] = value;
    }
  }
  let body: string | undefined;
  if (hasBody && a.body !== undefined) {
    body = JSON.stringify(a.body);
    headers["Content-Type"] = "application/json";
  }
  // Belt and braces: nothing reserved survives into the request, whatever the stored op says.
  for (const h of Object.keys(headers)) {
    if (h !== "Content-Type" && (reservedHeader(h, extra) || TRANSPORT_HEADERS.has(h.toLowerCase()))) throw new OpenApiCallError("header_not_allowed", `header not allowed: ${h}`);
  }

  const qs = query.toString();
  const url = new URL(`${base.origin}${base.path}${path}${qs ? `?${qs}` : ""}`);
  if (url.origin !== base.origin || !(url.pathname === base.path || url.pathname.startsWith(`${base.path}/`))) {
    throw new OpenApiCallError("bad_argument", "the call would leave the connector's base URL");
  }
  return { method: op.method, url: url.toString(), headers, ...(body !== undefined ? { body } : {}) };
}

function checkedBase(baseUrl: string): { origin: string; path: string } {
  const why = baseUrlProblem(baseUrl);
  if (why) throw new OpenApiCallError("bad_base_url", `bad base URL: ${why}`);
  const u = new URL(baseUrl);
  return { origin: u.origin, path: u.pathname.replace(/\/+$/, "") };
}

function primitive(name: string, v: unknown): string {
  if (typeof v === "string") return v;
  if (typeof v === "boolean") return String(v);
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  throw new OpenApiCallError("bad_argument", `${name}: expected a string, number or boolean`);
}

/** One path segment: refuses traversal and separators, also when percent-encoded (up to 4 layers), then encodes it. */
function pathSegment(name: string, v: unknown): string {
  const s = primitive(name, v);
  if (s === "") throw new OpenApiCallError("bad_argument", `${name}: a path param can't be empty`);
  let cur = s;
  for (let layer = 0; ; layer++) {
    if (/[\u0000-\u001f\u007f]/.test(cur)) throw new OpenApiCallError("bad_argument", `${name}: control characters aren't allowed in a path param`);
    if (cur === "." || cur.includes("..")) throw new OpenApiCallError("bad_argument", `${name}: ".." isn't allowed in a path param`);
    if (/[/\\]/.test(cur)) throw new OpenApiCallError("bad_argument", `${name}: path separators ("/", "\\", %2F, %5C) aren't allowed in a path param`);
    if (!/%[0-9A-Fa-f]{2}/.test(cur)) break;
    if (layer >= 4) throw new OpenApiCallError("bad_argument", `${name}: encoded too many times`);
    let next: string;
    try { next = decodeURIComponent(cur); } catch { throw new OpenApiCallError("bad_argument", `${name}: bad percent-encoding`); }
    if (next === cur) break;
    cur = next;
  }
  return encodeURIComponent(s);
}

// ------------------------------------------------------------------------------------------------------------- response
// #1364 slice 5, part 2 (§10.3 "Running it"). Author: [automapal-orcie-be-4].

export interface OpenApiResponse {
  readonly status: number;
  /** 2xx. A 4xx/5xx is passed back to the agent as is, with its body. */
  readonly ok: boolean;
  readonly kind: "json" | "text";
  /** The parsed body when it is JSON and fits in `MCP_LIMITS.outputChars`. */
  readonly json?: unknown;
  /** The body as text, cut at `MCP_LIMITS.outputChars`. */
  readonly text: string;
  readonly truncated: boolean;
}

const BINARY_TYPES = /^(image|audio|video|font|model)\/|^application\/(octet-stream|pdf|zip|gzip|x-gzip|x-tar|x-7z-compressed|x-rar-compressed|vnd\.|msword|wasm|x-protobuf|protobuf|grpc|cbor|msgpack|x-msgpack|bson)/;
const isJsonType = (t: string): boolean => t === "application/json" || t.endsWith("+json");

/**
 * The connector's answer as the tool result: status plus JSON or text, cut at `MCP_LIMITS.outputChars`. A 3xx is an error
 * (no redirects: a redirect could leave the pinned origin), binary bodies are refused, and JSON too long to keep whole is
 * returned cut, as text.
 */
export function readOpenApiResponse(status: number, contentType: string | null | undefined, bytes: Uint8Array): OpenApiResponse {
  if (!Number.isInteger(status) || status < 100 || status > 599) throw new OpenApiCallError("bad_status", `the connector answered with a bad status: ${String(status).slice(0, 16)}`);
  if (status >= 300 && status < 400) throw new OpenApiCallError("redirect", `the connector answered with a redirect (${status}); redirects aren't followed`);
  if (status < 200) throw new OpenApiCallError("bad_status", `the connector answered with an unexpected ${status}`);
  const type = (contentType ?? "").split(";")[0]!.trim().toLowerCase();
  if (BINARY_TYPES.test(type)) throw new OpenApiCallError("binary_body", `the connector sent a binary body (${type.slice(0, 64)}), which isn't supported`);
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { throw new OpenApiCallError("binary_body", "the connector sent a body that isn't UTF-8 text"); }
  // Text and unknown or missing types are sniffed: invalid UTF-8 or a NUL means binary, whatever the label says.
  // (TextDecoder drops a leading BOM.)
  if (text.includes("\u0000")) throw new OpenApiCallError("binary_body", "the connector sent a binary body");
  const ok = status < 300;
  const max = MCP_LIMITS.outputChars;
  if (text.length > max) {
    let cutAt = max;
    const last = text.charCodeAt(cutAt - 1);
    if (last >= 0xd800 && last <= 0xdbff) cutAt--; // don't split a surrogate pair
    return { status, ok, kind: "text", text: text.slice(0, cutAt), truncated: true };
  }
  if (isJsonType(type) || (type === "" && /^\s*[[{]/.test(text))) {
    try { return { status, ok, kind: "json", json: JSON.parse(text), text, truncated: false }; } catch { /* labelled JSON, isn't: pass it as text */ }
  }
  return { status, ok, kind: "text", text, truncated: false };
}

// ----------------------------------------------------------------------------------------------------------------- diff

export type OpenApiChange = "added" | "removed" | "changed" | "unchanged";

export interface OpenApiDiffEntry {
  readonly tool: string;
  readonly change: Exclude<OpenApiChange, "removed">;
  /** A changed op falls back to `write` until the owner ticks it again. */
  readonly label: OpenApiLabel;
  /** Only an unchanged op that was ticked stays ticked (default deny for new and changed ones). */
  readonly ticked: boolean;
  /** For a changed op: which parts differ (method, path, params, body, blocked). */
  readonly fields?: readonly string[];
}

export interface OpenApiDiff {
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly changed: readonly string[];
  readonly unchanged: readonly string[];
  /** One entry per new operation, in the new spec's order. */
  readonly ops: readonly OpenApiDiffEntry[];
}

/** JSON with object keys sorted, so a YAML and a JSON copy of the same schema compare equal. */
function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  if (isObj(v)) return `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stableJson(v[k])}`).join(",")}}`;
  return JSON.stringify(v) ?? "null";
}

function opFields(o: OpenApiStoredOp): Record<string, string> {
  const sortBy = <T>(xs: readonly T[], key: (x: T) => string) => [...xs].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
  return {
    method: o.method,
    path: o.pathTemplate,
    params: stableJson(sortBy(o.params, (p) => `${p.in}\u0000${p.name}`)),
    body: stableJson({ schema: o.bodySchema, required: o.bodySchema !== undefined ? o.bodyRequired === true : undefined }),
    blocked: stableJson({ headers: [...o.blocked.headers].sort(), query: [...o.blocked.query].sort() }),
  };
}

/**
 * What a re-import changes, matched by tool name. Added ops start unticked, removed ones are listed (and drop out of the
 * agent's set), changed ones fall back to `write` and unticked; only unchanged ticked ops stay ticked.
 */
export function diffOpenApiImport(oldOps: readonly OpenApiStoredOp[], newOps: readonly OpenApiStoredOp[], ticked: Iterable<string> = [], base?: { before: string; after: string }): OpenApiDiff {
  const tickedSet = new Set(ticked);
  // #1409 [automapal-orcie-be-4]: a moved base URL sends every operation somewhere new, so each one is changed and unticked.
  const baseMoved = base !== undefined && base.before !== base.after;
  const before = new Map(oldOps.map((o) => [o.tool, o]));
  const after = new Set(newOps.map((o) => o.tool));
  const added: string[] = [];
  const changed: string[] = [];
  const unchanged: string[] = [];
  const ops: OpenApiDiffEntry[] = [];
  for (const o of newOps) {
    const unsupported = "unsupported" in o && typeof (o as OpenApiOperation).unsupported === "string";
    const prev = before.get(o.tool);
    if (!prev) {
      added.push(o.tool);
      ops.push({ tool: o.tool, change: "added", label: openApiLabel(o.method), ticked: false });
      continue;
    }
    const a = opFields(prev);
    const b = opFields(o);
    const fields = [...(baseMoved ? ["baseUrl"] : []), ...Object.keys(a).filter((k) => a[k] !== b[k])];
    if (fields.length) {
      changed.push(o.tool);
      ops.push({ tool: o.tool, change: "changed", label: "write", ticked: false, fields });
    } else {
      unchanged.push(o.tool);
      ops.push({ tool: o.tool, change: "unchanged", label: openApiLabel(o.method), ticked: tickedSet.has(o.tool) && !unsupported });
    }
  }
  const removed = oldOps.filter((o) => !after.has(o.tool)).map((o) => o.tool);
  return { added, removed, changed, unchanged, ops };
}
