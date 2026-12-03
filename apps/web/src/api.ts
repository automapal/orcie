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
  constructor(readonly status: number) { super(`request failed (${status})`); }
}

export interface ApiOptions {
  fetch?: typeof fetch;
  /** Called once per 401 so the app can freeze the outbox and show the signed-out screen. */
  onSignedOut?: () => void;
}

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
    if (!res.ok) throw new ApiError(res.status);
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
  /**
   * Local test sign-in for the local build only (the server refuses it unless test login is on and
   * the request is local). A refusal here is not a revoked session, so it never signs the app out.
   */
  async localTestLogin(): Promise<void> {
    const res = await this.doFetch("/api/test/login", {
      method: "POST", credentials: "same-origin",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ as: "owner" }),
    });
    if (!res.ok) throw new ApiError(res.status);
    await this.session();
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

  async agents(): Promise<readonly AgentView[]> {
    return (await this.call<{ agents: AgentView[] }>("GET", "/api/agents")).agents;
  }
  async createAgent(body: CreateAgentBody): Promise<AgentView> {
    if (!AGENT_NAME_PATTERN.test(body.name)) throw new Error("invalid agent name");
    const closed: Record<string, unknown> = { name: body.name, providerId: body.providerId };
    if (body.model !== undefined) closed["model"] = body.model;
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
