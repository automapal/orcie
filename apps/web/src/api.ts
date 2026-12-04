// HTTP client for the platform API. Everything goes through one place so that the rules hold
// everywhere: ids are validated before they reach a path, writes carry the anti-forgery token
// (from the session body, never a URL), and a 401 anywhere means signed out.
import {
  AGENT_NAME_PATTERN, ROOM_TITLE_MAX, isValidId, isValidSeq,
  type AgentView, type ConversationView, type CreateAgentBody, type CreateRoomBody,
  type MessageView, type MessagesQuery, type PostMessageBody, type SessionBody, type ThreadSummary,
} from "./contract";
import { normalizeConversation, normalizeMessage, normalizeThread } from "./normalize";

export class SignedOutError extends Error {
  constructor() { super("signed out"); }
}
export class ApiError extends Error {
  /** A stable refusal code from the server, if it sent a well-formed one. Never the server's text. */
  constructor(readonly status: number, readonly code?: string) { super(`request failed (${status})`); }
}

async function errorCode(res: Response): Promise<string | undefined> {
  try {
    const body = (await res.json()) as { code?: unknown };
    return typeof body?.code === "string" && /^[a-z_]{1,40}$/.test(body.code) ? body.code : undefined;
  } catch { return undefined; }
}

export interface ApiOptions {
  fetch?: typeof fetch;
  /** Called once per 401 so the app can freeze the outbox and show the signed-out screen. */
  onSignedOut?: () => void;
}

export interface ProviderInfo { readonly id: string; readonly label: string; readonly ready: boolean }
export interface ThreadView { readonly parent: MessageView; readonly replies: readonly MessageView[] }
export interface PostResult { readonly message: MessageView; readonly thread?: ThreadSummary }

export class Api {
  private readonly doFetch: typeof fetch;
  private readonly onSignedOut: () => void;
  private csrf: string | undefined;

  constructor(opts: ApiOptions = {}) {
    this.doFetch = opts.fetch ?? ((...a) => fetch(...a));
    this.onSignedOut = opts.onSignedOut ?? (() => undefined);
  }

  csrfToken(): string | undefined { return this.csrf; }

  private async call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (method !== "GET") {
      if (this.csrf === undefined) throw new Error("session not loaded");
      headers["X-CSRF-Token"] = this.csrf;
      headers["Content-Type"] = "application/json";
    }
    const init: RequestInit = { method, headers, credentials: "same-origin" };
    if (body !== undefined) init.body = JSON.stringify(body);
    const res = await this.doFetch(path, init);
    if (res.status === 401) { this.onSignedOut(); throw new SignedOutError(); }
    if (!res.ok) throw new ApiError(res.status, await errorCode(res));
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }

  private static id(value: string): string {
    if (!isValidId(value)) throw new Error("invalid id");
    return value;
  }

  async session(): Promise<SessionBody> {
    const s = await this.call<SessionBody>("GET", "/api/session");
    this.csrf = s.csrfToken;
    return s;
  }
  async logout(): Promise<void> { await this.call("POST", "/api/session/logout", {}); this.csrf = undefined; }

  async conversations(): Promise<readonly ConversationView[]> {
    return (await this.call<{ conversations: ConversationView[] }>("GET", "/api/conversations")).conversations.map(normalizeConversation);
  }
  async messages(conversationId: string, q: MessagesQuery = {}): Promise<readonly MessageView[]> {
    const params: string[] = [];
    if (q.topOnly) params.push("topOnly=1");
    if (q.before !== undefined) { if (!isValidSeq(q.before)) throw new Error("invalid message number"); params.push(`before=${q.before}`); }
    if (q.limit !== undefined) params.push(`limit=${Math.min(Math.max(Math.trunc(q.limit), 1), 200)}`);
    const qs = params.length ? `?${params.join("&")}` : "";
    return (await this.call<{ messages: MessageView[] }>("GET", `/api/conversations/${Api.id(conversationId)}/messages${qs}`)).messages.map(normalizeMessage);
  }
  async postMessage(conversationId: string, body: PostMessageBody): Promise<PostResult> {
    const closed: Record<string, unknown> = { text: body.text, clientMessageId: body.clientMessageId };
    if (body.parentSeq !== undefined) closed["parentSeq"] = body.parentSeq;
    const r = await this.call<PostResult>("POST", `/api/conversations/${Api.id(conversationId)}/messages`, closed);
    return { message: normalizeMessage(r.message), ...(r.thread ? { thread: normalizeThread(r.thread) } : {}) };
  }

  /** Providers the server has registered, and whether each has a working login. */
  async providers(): Promise<readonly ProviderInfo[]> {
    const body = await this.call<{ providers?: unknown }>("GET", "/api/providers");
    const raw = Array.isArray(body.providers) ? body.providers : [];
    const out: ProviderInfo[] = [];
    for (const p of raw as Array<{ id?: unknown; label?: unknown; ready?: unknown }>) {
      if (typeof p?.id !== "string" || !isValidId(p.id)) continue;
      out.push({ id: p.id, label: typeof p.label === "string" && p.label.length > 0 ? p.label : p.id, ready: p.ready === true });
    }
    return out;
  }
  /** A top-level message and its replies. No grant on the conversation means 404, like the conversation. */
  async thread(conversationId: string, seq: number): Promise<ThreadView> {
    if (!isValidSeq(seq)) throw new Error("invalid message number");
    const t = await this.call<ThreadView>("GET", `/api/conversations/${Api.id(conversationId)}/threads/${seq}`);
    return { parent: normalizeMessage(t.parent), replies: (t.replies ?? []).map(normalizeMessage) };
  }
  /** Stop an agent: cancels its running turn and clears its queue (spec 01.9). Owner only. */
  async stopAgent(agentId: string): Promise<void> {
    await this.call("POST", `/api/agents/${Api.id(agentId)}/stop`, {});
  }
  async agents(): Promise<readonly AgentView[]> {
    return (await this.call<{ agents: AgentView[] }>("GET", "/api/agents")).agents;
  }
  async createAgent(body: CreateAgentBody): Promise<AgentView> {
    if (!AGENT_NAME_PATTERN.test(body.name)) throw new Error("invalid agent name");
    const closed: Record<string, unknown> = { name: body.name, providerId: body.providerId };
    if (body.model !== undefined) closed["model"] = body.model;
    if (body.resources !== undefined) {
      const { cpus, memoryMb } = body.resources;
      if (!Number.isFinite(cpus) || !Number.isFinite(memoryMb) || cpus <= 0 || memoryMb <= 0) throw new Error("invalid resources");
      closed["resources"] = { cpus, memoryMb };
    }
    return this.call("POST", "/api/agents", closed);
  }
  async createRoom(body: CreateRoomBody): Promise<ConversationView> {
    if (body.title.length < 1 || body.title.length > ROOM_TITLE_MAX) throw new Error("invalid room title");
    for (const a of body.agentIds) Api.id(a);
    return this.call("POST", "/api/rooms", { title: body.title, agentIds: [...body.agentIds] });
  }
  async addRoomMember(roomId: string, agentId: string): Promise<void> {
    return this.call("POST", `/api/rooms/${Api.id(roomId)}/members`, { agentId: Api.id(agentId) });
  }
}
