import { describe, expect, it } from "vitest";
import { M1_ROUTES, FORBIDDEN_POST_FIELDS, POST_MESSAGE_FIELDS, sendDedupeKey, type PostMessageBody, noticeVisibleToMembers, type NoticeCode, countsTowardOwnerUnread, type ConversationView, type ThreadSummary, isValidId, isValidSeq, type StreamEvent, assertNever } from "@orcie/contract";
import { createRouteRegistry } from "../../src/route-registry.js";

describe("M1 route table", () => {
  it("registers cleanly: no duplicates, no crossing patterns", () => {
    const r = createRouteRegistry();
    for (const p of M1_ROUTES) r.register(p);
    r.assertCovers(M1_ROUTES);
  });

  it("leaves unlisted routes owner-only", () => {
    const r = createRouteRegistry();
    for (const p of M1_ROUTES) r.register(p);
    expect(r.resolve("GET", "/api/apps")).toEqual({ access: "owner", registered: false });
    expect(r.resolve("DELETE", "/api/conversations/abc")).toEqual({ access: "owner", registered: false });
  });

  it("only the health route is public", () => {
    expect(M1_ROUTES.filter((p) => p.access === "health").map((p) => p.pattern)).toEqual(["/api/health"]);
  });

  it("requires a send grant to post and owner to upload", () => {
    const r = createRouteRegistry();
    for (const p of M1_ROUTES) r.register(p);
    expect(r.resolve("POST", "/api/conversations/abc/messages").access).toBe("member");
    expect(r.resolve("POST", "/api/files").access).toBe("owner");
  });
});

describe("id rules", () => {
  it("accepts the contract id format only", () => {
    expect(isValidId("room-1_A")).toBe(true);
    for (const bad of ["", "..", "a/b", "a b", "a%2fb", "x".repeat(65), 7, null]) {
      expect(isValidId(bad), String(bad)).toBe(false);
    }
  });
  it("accepts positive safe integers as message numbers", () => {
    expect(isValidSeq(1)).toBe(true);
    for (const bad of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "1", NaN]) {
      expect(isValidSeq(bad), String(bad)).toBe(false);
    }
  });
});

describe("stream events", () => {
  it("can be handled exhaustively on the type field", () => {
    const describeEvent = (ev: StreamEvent): string => {
      switch (ev.type) {
        case "message": return `m${ev.message.seq}`;
        case "conversation": return `c${ev.unread}`;
        case "agent": return ev.status;
        case "typing": return ev.on ? "typing" : "idle";
        case "activity": return "item" in ev ? ev.item.summary : String(ev.update.ok);
        case "session-revoked": return "revoked";
        case "resync": return "resync";
        case "pause": return ev.paused ? "paused" : "running";
        case "request": return `request ${ev.request.id}`;
        case "browser": return `${ev.agentId} ${ev.state.holder}`;
        case "hire_plan": return `plan ${ev.plan.conversationId}`;
        case "access": return `waiting ${ev.waiting}`;
        case "notices": return `notices ${ev.open}`;
        case "invites": return `invites ${ev.waiting}`;
        case "room_pending": return `room_pending ${ev.waiting}`;
        case "remotedm.updated": return `remotedm ${ev.dmId}`;
        case "room_activity": return `activity ${ev.agentId} ${ev.state}`;
        case "room_changed": return `room ${ev.conversationId}`;
        case "proposal": return `proposal ${ev.agentId} ${ev.proposal.id}`;
        case "server-drain": return `drain ${ev.draining} ${ev.running.length}`;
        case "provider-setup": return `setup ${ev.providerId} ${ev.state}`;
        case "notify": return `notify ${ev.personId}`;
        case "perms.changed": return `perms ${ev.role} ${ev.perms.length}`;
        case "policy.changed": return `policy ${ev.version}`; // #1672 slice 3 [automapal-orcie-be-3]
        case "todos.changed": return `todos ${ev.personId}`;
        default: return assertNever(ev);
      }
    };
    expect(describeEvent({ id: 1, type: "resync" })).toBe("resync");
  });
});

describe("conversations and threads", () => {
  it("agent-to-agent chats do not count toward the owner's unread total", () => {
    expect(countsTowardOwnerUnread("agent-pair")).toBe(false);
    expect(countsTowardOwnerUnread("room")).toBe(true);
    expect(countsTowardOwnerUnread("owner-dm")).toBe(true);
  });

  it("has a thread route readable by viewers, owner-only when nothing else matches", () => {
    const r = createRouteRegistry();
    for (const p of M1_ROUTES) r.register(p);
    expect(r.resolve("GET", "/api/conversations/abc/threads/4").access).toBe("viewer");
    expect(r.resolve("POST", "/api/conversations/abc/threads/4").access).toBe("owner");
    expect(r.resolve("GET", "/api/conversations/abc/threads/..").registered).toBe(false);
  });

  it("types a reply event with the parent and updated count", () => {
    const thread: ThreadSummary = { parentSeq: 3, replyCount: 2, lastReplyAt: "2026-12-03T10:00:00Z" };
    const ev: StreamEvent = {
      id: 9,
      type: "message",
      thread,
      message: {
        conversationId: "c1", seq: 8, senderId: "u", senderName: "Owner", senderRole: "owner", text: "hi", attachments: [],
        createdAt: "2026-12-03T10:00:00Z", parentSeq: 3,
      },
    };
    expect(ev.type === "message" && ev.thread?.replyCount).toBe(2);
    const view: ConversationView = { id: "c1", kind: "room", title: "t", unread: 0, lastSeq: 7, lastMessageAt: null, memberIds: [], lastPreview: "" };
    expect(view.lastSeq).toBe(7);
  });
});

describe("message view", () => {
  it("carries author name and attachments; tainted is optional (owner views only)", () => {
    const ev: StreamEvent = {
      id: 3, type: "message",
      message: {
        conversationId: "c1", seq: 1, senderId: "a1", senderName: "Ada", senderRole: "agent", text: "done",
        createdAt: "2026-12-03T10:00:00Z",
        attachments: [{ url: "/api/files/f1", contentType: "image/png", name: "x.png", size: 10 }],
      },
    };
    expect(ev.type === "message" && ev.message.attachments[0]?.contentType).toBe("image/png");
    expect(ev.type === "message" && ev.message.tainted).toBeUndefined();
  });
});

describe("notices, work log and typing", () => {
  it("stores a platform notice as a system message with a fixed code", () => {
    const code: NoticeCode = "paused-fan-out";
    const ev: StreamEvent = {
      id: 6, type: "message",
      message: {
        conversationId: "c1", seq: 9, senderId: "system", senderName: "system", senderRole: "system",
        text: "Fan-out paused", createdAt: "2026-12-03T10:00:00Z", attachments: [], noticeCode: code,
      },
    };
    expect(ev.type === "message" && ev.message.noticeCode).toBe("paused-fan-out");
  });
  it("has an optional owner-only work log and a typing event", () => {
    const m: StreamEvent = {
      id: 7, type: "message",
      message: {
        conversationId: "c1", seq: 10, senderId: "a1", senderName: "Ada", senderRole: "agent", text: "x",
        createdAt: "2026-12-03T10:00:00Z", attachments: [], workLog: [{ kind: "tool", tool: "search", text: "ok" }],
      },
    };
    const t: StreamEvent = { id: 8, type: "typing", conversationId: "c1", agentId: "a1", on: true };
    expect([m.type, t.type]).toEqual(["message", "typing"]);
  });
});

describe("notice codes", () => {
  it("keeps budget and approval notices away from members", () => {
    expect(noticeVisibleToMembers("budget-stop")).toBe(false);
    expect(noticeVisibleToMembers("approval-expired")).toBe(false);
    for (const c of ["paused-fan-out", "agent-failed", "agent-unavailable"] as const) {
      expect(noticeVisibleToMembers(c), c).toBe(true);
    }
  });
});

describe("post body and retry dedupe", () => {
  it("allows only text, clientMessageId, parentSeq, attachmentIds and allowSecret (#207)", () => {
    expect([...POST_MESSAGE_FIELDS].sort()).toEqual(["allowSecret", "attachmentIds", "clientMessageId", "parentSeq", "text"]);
    for (const f of FORBIDDEN_POST_FIELDS) expect(POST_MESSAGE_FIELDS.includes(f), f).toBe(false);
  });
  it("uses the contract id format for clientMessageId", () => {
    const body: PostMessageBody = { text: "hi", clientMessageId: "m-1_a" };
    expect(isValidId(body.clientMessageId)).toBe(true);
    expect(isValidId("a/b")).toBe(false);
  });
  it("dedupes on sender, conversation and client id, with no key collisions", () => {
    expect(sendDedupeKey("u1", "c1", "m1")).toBe(sendDedupeKey("u1", "c1", "m1"));
    expect(sendDedupeKey("u1", "c1", "m1")).not.toBe(sendDedupeKey("u2", "c1", "m1"));
    expect(sendDedupeKey("u1", "c1", "m1")).not.toBe(sendDedupeKey("u1", "c2", "m1"));
    expect(sendDedupeKey("a", "b-c", "d")).not.toBe(sendDedupeKey("a-b", "c", "d"));
  });
});

describe("agent and room routes", () => {
  it("are owner-only and registered without crossing patterns", () => {
    const r = createRouteRegistry();
    for (const p of M1_ROUTES) r.register(p);
    for (const [m, path] of [["GET", "/api/agents"], ["POST", "/api/agents"], ["POST", "/api/rooms"]] as const) {
      expect(r.resolve(m, path), `${m} ${path}`).toEqual({ access: "owner", registered: true });
    }
    // #1659 slice 3 [automapal-orcie-be-4] (d1659 §6): a room admin adds people and agents, so the members route is a member route.
    expect(r.resolve("POST", "/api/rooms/g1/members")).toEqual({ access: "member", registered: true });
  });
});
