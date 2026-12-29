// #1669 slice 2 [automapal-orcie-be]: the service on its own, with the real SQLite table and a recording store and router.
// close() posts a server-made result once even when two sweeps hold the same open row; a result wakes the assigner unless it
// is an external agent, which reads it from its inbox.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TODO_LIMITS } from "@orcie/contract";
import { createTodoService, type TodoDeps } from "../../src/domain/todos.js";
import { openSqliteTodos, type TodoRow, type TodoTable } from "../../src/adapters/sqlite-todos.js";
import { EXTERNAL_PROVIDER } from "../../src/domain/conversation-router.js";
import type { Person } from "../../src/adapters/sqlite-people.js";

const DAY = 86_400_000;
const NOW = new Date("2026-12-29T12:00:00Z");
let dir: string | undefined;
let table: TodoTable | undefined;
afterEach(() => { table?.close(); table = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = undefined; });

function world(opts: { provider: string; bCanRead?: boolean }) {
  dir = mkdtempSync(join(tmpdir(), "d1669-close-"));
  const real = openSqliteTodos(dir, "ws");
  table = real;
  const posted: Array<{ conversationId: string; meta?: unknown }> = [];
  const audits: string[] = [];
  const wakes: Array<[string, string[]]> = [];
  const b: Person = { id: "p-b", role: "member", state: "approved" } as Person;
  const a: Person = { id: "p-a", role: "owner", state: "approved" } as Person;
  let bCanRead = opts.bCanRead ?? true;
  /** The table, with a hook that runs between a sweep's read of the open rows and its writes. */
  let between: (() => void) | undefined;
  const todos: TodoTable = { ...real, openAll() { const rows = real.openAll(); const f = between; between = undefined; f?.(); return rows; } };
  const deps: TodoDeps = {
    todos,
    store: {
      agent: (id: string) => (id === "ag" ? { id, name: "Ag", providerId: opts.provider } : undefined),
      conversation: (id: string) => ({ id, title: "Room" }),
      append: (m: { conversationId: string; meta?: unknown }) => { posted.push(m); return {}; },
      publishEvent: () => {},
    } as unknown as TodoDeps["store"],
    router: { wakeIn: (cid, ids) => { wakes.push([cid, ids]); } },
    audit: { record: (e: { kind: string }) => { audits.push(e.kind); } } as unknown as TodoDeps["audit"],
    clock: { now: () => NOW } as TodoDeps["clock"],
    people: { get: (id: string) => (id === b.id ? b : id === a.id ? a : undefined), list: () => [a, b] } as unknown as TodoDeps["people"],
    roles: { of: () => ["rooms.read", "rooms.post"] },
    canSee: (p) => p.id !== b.id || bCanRead,
    canPost: () => true,
    pluginTargetOk: () => true,
    personName: (p) => p.id,
  };
  const svc = createTodoService(deps);
  const row = (createdAt: Date): TodoRow => ({
    workspace_id: "ws", id: "td_1", conversation_id: "room", agent_id: "ag", on_behalf_of: a.id, recipient_id: b.id, state: "open",
    title: "Sign the form", body: null, action: null, links: null, due: null, idem_key: null, tainted: 0, created_at: createdAt.toISOString(),
    handled_by: null, handled_at: null, note: null,
  });
  return {
    svc, real, posted, audits, wakes, b, row,
    loseAccess: () => { bCanRead = false; },
    during: (f: () => void) => { between = f; },
  };
}

describe("#1669 close() posts a server-made result once", () => {
  it("the expiry sweep runs while a recheck holds the same open row: one result, one audit line, one wake", () => {
    const w = world({ provider: "claude" });
    expect(w.real.insert(w.row(new Date(NOW.getTime() - TODO_LIMITS.maxAgeDays * DAY - 60_000)))).toBe(true);
    w.loseAccess();
    // The recheck reads td_1 as open, then the sweep expires it before the recheck closes it.
    w.during(() => w.svc.sweep());
    w.svc.recheckAll();
    expect(w.posted.filter((m) => (m.meta as { todoId?: string } | undefined)?.todoId === "td_1")).toHaveLength(1);
    expect(w.posted[0]!.meta).toEqual({ todoId: "td_1", state: "expired" });
    expect(w.audits.filter((k) => k === "todo.expired" || k === "todo.withdrawn")).toEqual(["todo.expired"]);
    expect(w.wakes).toHaveLength(1);
    expect(w.real.row("td_1")).toMatchObject({ state: "expired", handled_by: "system" });
  });
});

describe("#1669 a result wakes the assigner unless it is external", () => {
  it("an external assigner is not woken; the result is still posted in the room for its inbox", () => {
    const w = world({ provider: EXTERNAL_PROVIDER });
    expect(w.real.insert(w.row(new Date(NOW.getTime() - DAY)))).toBe(true);
    expect(w.svc.act(w.b, "td_1", "complete", undefined).status).toBe(200);
    expect(w.posted).toHaveLength(1);
    expect(w.posted[0]).toMatchObject({ conversationId: "room", meta: { todoId: "td_1", state: "done" } });
    expect(w.wakes).toEqual([]);
  });
  it("a non-external assigner is woken once in the source room", () => {
    const w = world({ provider: "claude" });
    expect(w.real.insert(w.row(new Date(NOW.getTime() - DAY)))).toBe(true);
    expect(w.svc.act(w.b, "td_1", "complete", undefined).status).toBe(200);
    expect(w.wakes).toEqual([["room", ["ag"]]]);
  });
});
