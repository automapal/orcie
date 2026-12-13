import type { ModelRules } from "./model-proxy.js";
import { PROVIDERS } from "@orcie/contract";

// D103, D46 Gemini half: what a Gemini agent's model call may contain on its way to Google, and how it is made with the owner's
// Google sign-in. The container's CLI speaks the plain Gemini API to the tunnel (API-key mode, the turn's key); the server checks
// the call against allow-lists, wraps it into the Code Assist call the account's plan quota pays for, adds the real token, and
// unwraps the answer. Allow-lists, not deny-lists, measured from the pinned CLI (tools/versions.env) against a mock API.
// Same reason as the other providers: provider-side tools (search, code execution, URL fetching), file ids and stored server
// state could get around the egress rules and /decide.

export const CODE_ASSIST = "https://cloudcode-pa.googleapis.com";
const GEMINI_MODELS: readonly string[] = PROVIDERS["gemini"]?.models ?? [];
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The calls the pinned CLI makes through the tunnel: generating (streamed or not) and counting, on one of the provider's models. */
const PATH = /^\/v1beta\/models\/([A-Za-z0-9._-]{1,100}):(streamGenerateContent|generateContent|countTokens)(\?alt=sse)?$/;
export function parseGeminiPath(path: string): { model: string; method: "streamGenerateContent" | "generateContent" | "countTokens" } | undefined {
  const m = PATH.exec(path);
  return m && m[1] && GEMINI_MODELS.includes(m[1]) ? { model: m[1], method: m[2] as "streamGenerateContent" | "generateContent" | "countTokens" } : undefined;
}
export const allowedGemini = (method: string, path: string): boolean => method === "POST" && parseGeminiPath(path) !== undefined;

/** Top-level fields of a request. Not cachedContent or labels (server-side state). */
export const GEMINI_BODY_KEYS: readonly string[] = ["contents", "systemInstruction", "tools", "toolConfig", "generationConfig", "safetySettings"];
/** Plain client tools only: function declarations. No googleSearch, codeExecution, urlContext, retrieval or maps. */
const TOOL_KEYS = ["functionDeclarations"];
const PART_KEYS = ["text", "thought", "thoughtSignature", "functionCall", "functionResponse", "inlineData"];
const GENERATION_KEYS = ["temperature", "topP", "topK", "candidateCount", "maxOutputTokens", "stopSequences", "responseMimeType", "responseSchema", "responseJsonSchema", "thinkingConfig", "seed", "presencePenalty", "frequencyPenalty"];
const MAX_DEPTH = 8;

function partsRefusal(parts: unknown, depth = 0): string | undefined {
  if (!Array.isArray(parts)) return "parts must be a list";
  if (depth > MAX_DEPTH) return "content is nested too deep";
  for (const p of parts) {
    if (!isObj(p)) return "a part must be an object";
    for (const k of Object.keys(p)) if (!PART_KEYS.includes(k)) return `part field ${k.slice(0, 40)} is not allowed through the platform`;
    // Data only, never a URL or a stored file Google would fetch (fileData, executableCode, codeExecutionResult are not in PART_KEYS).
    const d = p["inlineData"];
    if (d !== undefined && !(isObj(d) && typeof d["data"] === "string" && typeof d["mimeType"] === "string" && /^image\/[a-z0-9.+-]{1,40}$/.test(d["mimeType"]) && Object.keys(d).every((k) => k === "data" || k === "mimeType")))
      return "inline data must be an image";
  }
  return undefined;
}

/** Why a request body is refused, or undefined. `hired` is the model of the agent; the path's model must be it. */
export function geminiBodyRefusal(hired: string, path: string, raw: ArrayBuffer): string | undefined {
  const p = parseGeminiPath(path);
  if (!p) return "not allowed through the platform";
  if (p.model !== hired) return "the model is not the one this agent was hired with";
  let b: unknown;
  try { b = JSON.parse(new TextDecoder().decode(raw)); } catch { return "the request is not JSON"; }
  if (!isObj(b)) return "the request must be an object";
  for (const k of Object.keys(b)) if (!GEMINI_BODY_KEYS.includes(k)) return `field ${k.slice(0, 40)} is not allowed through the platform`;
  if (b["contents"] !== undefined) {
    if (!Array.isArray(b["contents"])) return "contents must be a list";
    for (const c of b["contents"]) {
      if (!isObj(c)) return "a content must be an object";
      for (const k of Object.keys(c)) if (!["role", "parts"].includes(k)) return `content field ${k.slice(0, 40)} is not allowed through the platform`;
      if (c["role"] !== undefined && !["user", "model", "function"].includes(String(c["role"]))) return "a content role is not allowed through the platform";
      const why = partsRefusal(c["parts"]); if (why) return why;
    }
  }
  if (b["systemInstruction"] !== undefined) {
    const s = b["systemInstruction"];
    if (!isObj(s)) return "the system instruction must be an object";
    const why = partsRefusal(s["parts"]); if (why) return why;
  }
  if (b["tools"] !== undefined) {
    if (!Array.isArray(b["tools"])) return "tools must be a list";
    for (const t of b["tools"]) {
      if (!isObj(t)) return "a tool must be an object";
      for (const k of Object.keys(t)) if (!TOOL_KEYS.includes(k)) return `tool type ${k.slice(0, 40)} is not allowed through the platform`;
    }
  }
  if (b["generationConfig"] !== undefined) {
    if (!isObj(b["generationConfig"])) return "generationConfig must be an object";
    for (const k of Object.keys(b["generationConfig"])) if (!GENERATION_KEYS.includes(k)) return `generationConfig field ${k.slice(0, 40)} is not allowed through the platform`;
  }
  return undefined;
}

// ---- Where a Gemini agent's calls go, and with which credential ----

/** The owner's Google sign-in as stored: the CLI's "Login with Google" account. Never leaves the server. */
export interface GoogleCredential { accessToken: string; refreshToken?: string; expiresAt?: number; projectId: string; email?: string }
const TOKEN = /^[\x21-\x7e]{20,4000}$/;
const PROJECT = /^[A-Za-z0-9._:-]{1,100}$/;
export function parseGoogleCredential(stored: string): GoogleCredential | undefined {
  let j: unknown;
  try { j = JSON.parse(stored); } catch { return undefined; }
  if (!isObj(j) || j["kind"] !== "google") return undefined;
  const a = j["accessToken"], p = j["projectId"], r = j["refreshToken"], e = j["expiresAt"], m = j["email"];
  if (typeof a !== "string" || !TOKEN.test(a) || typeof p !== "string" || !PROJECT.test(p)) return undefined;
  return { accessToken: a, projectId: p, ...(typeof r === "string" && TOKEN.test(r) ? { refreshToken: r } : {}), ...(typeof e === "number" ? { expiresAt: e } : {}), ...(typeof m === "string" && m.length <= 200 ? { email: m } : {}) };
}

/**
 * The tunnelled Gemini API call as the account's Code Assist call (what the CLI itself sends with "Login with Google"): the
 * generate call is wrapped with the model, the account's project and a prompt id; a count is wrapped with the model.
 */
export function wrapForCodeAssist(path: string, raw: ArrayBuffer, project: string, promptId: string): ArrayBuffer {
  const p = parseGeminiPath(path);
  if (!p) throw new Error("not a Gemini call");
  const req = JSON.parse(new TextDecoder().decode(raw)) as Record<string, unknown>;
  const out = p.method === "countTokens"
    ? { request: { model: `models/${p.model}`, contents: req["contents"] ?? [] } }
    : { model: p.model, project, user_prompt_id: promptId, request: req };
  const bytes = new TextEncoder().encode(JSON.stringify(out));
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/** `{"response": X, "traceId": …}` -> X, per SSE `data:` line or for a whole JSON body; anything else passes through. */
export function unwrapCodeAssistLine(line: string): string {
  const m = /^data: ?(.*)$/.exec(line);
  const text = m ? m[1]! : line;
  if (!text.startsWith("{")) return line;
  try {
    const j = JSON.parse(text) as unknown;
    if (isObj(j) && isObj(j["response"])) return (m ? "data: " : "") + JSON.stringify(j["response"]);
  } catch { /* partial or not JSON: left as it is */ }
  return line;
}

/** A stream transform that unwraps each complete SSE line (or the single JSON body, buffered, when the answer is not a stream). */
export function unwrapCodeAssistStream(sse: boolean): TransformStream<Uint8Array, Uint8Array> {
  const dec = new TextDecoder(), enc = new TextEncoder();
  let buf = "";
  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, ctl) {
      buf += dec.decode(chunk, { stream: true });
      if (!sse) return;
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, nl); buf = buf.slice(nl + 1); ctl.enqueue(enc.encode(unwrapCodeAssistLine(line.replace(/\r$/, "")) + "\n")); }
    },
    flush(ctl) { if (buf) ctl.enqueue(enc.encode(sse ? unwrapCodeAssistLine(buf) : unwrapCodeAssistLine(buf.trim()))); },
  });
}

/** Forwarded from the CLI: content-type and accept only. Its user agent, client and installation headers never leave. */
const GEMINI_FORWARD = ["content-type", "accept"] as const;

/**
 * The Google sign-in goes only to the Code Assist host's v1internal generate and count calls, with no fallback. `base` is only for
 * tests (a fake). `promptId` makes the prompt id of a call (random in production).
 */
export function geminiRules(o: { base?: string; promptId?: () => string } = {}): ModelRules {
  const base = o.base ?? CODE_ASSIST;
  const promptId = o.promptId ?? (() => crypto.randomUUID());
  return {
    provider: "gemini",
    allowed: allowedGemini,
    headerRefusal: () => undefined,
    bodyRefusal: (hired, raw, _web, path) => geminiBodyRefusal(hired, path, raw),
    upstream(path, client, stored) {
      const cred = parseGoogleCredential(stored);
      if (!cred) return { refused: "the Gemini sign-in is not usable; sign in again" };
      const p = parseGeminiPath(path.split("#")[0]!);
      if (!p) return { refused: "not allowed through the platform" };
      const c = isObj(client) ? client : {};
      const headers: Record<string, string> = {};
      for (const h of GEMINI_FORWARD) { const v = c[h]; if (typeof v === "string" && v.length <= 200 && !/[\r\n\0]/.test(v)) headers[h] = v; }
      return { url: `${base}/v1internal:${p.method}${p.method === "streamGenerateContent" ? "?alt=sse" : ""}`, headers: { ...headers, "content-type": "application/json", authorization: `Bearer ${cred.accessToken}` } };
    },
    rewrite: (raw, path, stored) => wrapForCodeAssist(path, raw, parseGoogleCredential(stored)?.projectId ?? "", promptId()),
    transformResponse: (path) => unwrapCodeAssistStream(parseGeminiPath(path)?.method === "streamGenerateContent"),
  };
}
