import { describe, it, expect } from "vitest";
import { createServer } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { buildCall, CLI_TOOLS, helpText, main } from "../src/cli.js";
import { TOOLS } from "../src/tools.js";

const usageErr = (argv: string[]) => { try { buildCall(argv); return ""; } catch (e) { return (e as Error).message; } };

describe("#372 orcie-tool CLI: argument mapping", () => {
  it("offers every platform tool except the vault ones (which stay on MCP for D69)", () => {
    expect(CLI_TOOLS).toContain("remember");
    expect(CLI_TOOLS).toContain("create_room");
    for (const v of ["vault_list", "vault_get", "vault_request", "vault_fill"]) expect(CLI_TOOLS).not.toContain(v);
    expect(CLI_TOOLS).toEqual(TOOLS.map((t) => t.name).filter((n) => !n.startsWith("vault_")));
    // Every command name has a mapping in buildCall (through --json fallback for any of them).
    for (const n of CLI_TOOLS) expect(buildCall([n, "--json", "{}"]).name).toBe(n);
    expect(usageErr(["vault_get", "x"])).toMatch(/unknown command/);
  });
  it("maps legacy-style commands to the tool arguments", () => {
    expect(buildCall(["remember", "the owner prefers small PRs"])).toEqual({ name: "remember", args: { text: "the owner prefers small PRs" } });
    expect(buildCall(["recall", "token plan", "--limit", "5"])).toEqual({ name: "recall", args: { query: "token plan", limit: 5 } });
    expect(buildCall(["list_rooms"]).args).toEqual({});
    expect(buildCall(["read_room", "#orcie-team", "--limit", "10"]).args).toEqual({ room: "#orcie-team", limit: 10 });
    expect(buildCall(["read_room", "dm:owner"]).args).toEqual({ to: "owner" });
    expect(buildCall(["read_room", "conv-123", "--before", "40"]).args).toEqual({ conversationId: "conv-123", before: 40 });
    expect(buildCall(["send_message", "owner", "hello there"]).args).toEqual({ to: "owner", text: "hello there" });
    expect(buildCall(["send_message", "user", "hi"]).args).toEqual({ to: "owner", text: "hi" });
    expect(buildCall(["send_message", "#orcie-team", "status"]).args).toEqual({ room: "#orcie-team", text: "status" });
    expect(buildCall(["send_message", "be-2", "look at #12"]).args).toEqual({ to: "be-2", text: "look at #12" });
    expect(buildCall(["send_message", "--to", "owner", "hi"]).args).toEqual({ to: "owner", text: "hi" });
    expect(buildCall(["remind_me", "20m", "check the build"]).args).toEqual({ in: "20m", note: "check the build" });
    expect(buildCall(["remind_me", "2026-12-05T09:00Z", "check it"]).args).toEqual({ at: "2026-12-05T09:00Z", note: "check it" });
    expect(buildCall(["still_working", "15"]).args).toEqual({ minutes: 15 });
    expect(buildCall(["self_update", "skills", "TypeScript"]).args).toEqual({ field: "skills", value: "TypeScript" });
    expect(buildCall(["runbook_write", "deploy", "step one"]).args).toEqual({ name: "deploy", text: "step one" });
    expect(buildCall(["runbook_read", "deploy"]).args).toEqual({ name: "deploy" });
    expect(buildCall(["runbook_delete", "deploy"]).args).toEqual({ name: "deploy" });
    expect(buildCall(["runbook_list"]).args).toEqual({});
    expect(buildCall(["task_add", "Fix #372", "Make the CLI"]).args).toEqual({ title: "Fix #372", text: "Make the CLI" });
    expect(buildCall(["task_add", "T", "body", "--dueAt", "2026-12-06T09:00Z"]).args).toEqual({ title: "T", text: "body", dueAt: "2026-12-06T09:00Z" });
    expect(buildCall(["task_finish", "t-1", "done"]).args).toEqual({ id: "t-1", ok: true, result: "done" });
    expect(buildCall(["task_finish", "t-1", "broke", "--fail", "--evidence", "log"]).args).toEqual({ id: "t-1", ok: false, result: "broke", evidence: "log" });
    expect(buildCall(["promise_add", "ship it", "--due", "2026-12-20T00:00Z"]).args).toEqual({ text: "ship it", due: "2026-12-20T00:00Z" });
    expect(buildCall(["promise_list", "--all"]).args).toEqual({ all: true });
    expect(buildCall(["promise_list"]).args).toEqual({});
    expect(buildCall(["ask_owner", "decision", "Which model?", "--option", "A", "--option", "B", "--urgency", "high"]).args).toEqual({ kind: "decision", title: "Which model?", options: ["A", "B"], urgency: "high" });
    expect(buildCall(["ask_owner", "approval", "Delete repo", "--action", "delete repo X"]).args).toEqual({ kind: "approval", title: "Delete repo", action: "delete repo X" });
    expect(buildCall(["check_request", "#12"]).args).toEqual({ id: 12 });
    expect(buildCall(["use_approval", "12", "delete repo X"]).args).toEqual({ id: 12, action: "delete repo X" });
    expect(buildCall(["report_status", "shipped #372"]).args).toEqual({ text: "shipped #372" });
    expect(buildCall(["fetch_file", "f_abc"]).args).toEqual({ id: "f_abc" });
    expect(buildCall(["share_file", "/data/report.md", "the report"]).args).toEqual({ path: "/data/report.md", caption: "the report" });
    expect(buildCall(["request_browser_help", "sign in"]).args).toEqual({ reason: "sign in" });
    expect(buildCall(["hire_agent", "pm", "--role", "PM", "--cpus", "1", "--memoryMb", "2048", "--team", "Product"]).args).toEqual({ name: "pm", resources: { cpus: 1, memoryMb: 2048 }, profile: { role: "PM" }, org: { team: "Product" } });
    expect(buildCall(["set_agent_org", "be", "--team", "Backend", "--manager", "lead"]).args).toEqual({ agent: "be", team: "Backend", manager: "lead" });
    expect(buildCall(["create_room", "Design", "a-1", "a-2"]).args).toEqual({ title: "Design", agentIds: ["a-1", "a-2"] });
    expect(buildCall(["propose_plan", "--name", "pm", "--size", "standard"]).args).toEqual({ name: "pm", size: "standard" });
    expect(buildCall(["read_room", "--json", '{"room":"#x","limit":3}']).args).toEqual({ room: "#x", limit: 3 });
    expect(buildCall(["remember", "--json", '{"text":"via json"}']).args).toEqual({ text: "via json" });
  });
  it("#1669 [automapal-orcie-be-4]: maps the to-do commands to the tool arguments", () => {
    expect(buildCall(["list_todo_recipients"])).toEqual({ name: "list_todo_recipients", args: {} });
    expect(buildCall(["list_todo_recipients", "--conversationId", "c_1"]).args).toEqual({ conversationId: "c_1" });
    expect(buildCall(["assign_todo", "p_1", "Review the MR"])).toEqual({ name: "assign_todo", args: { recipientId: "p_1", title: "Review the MR" } });
    expect(buildCall(["assign_todo", "p_1", "Review the MR", "--body", "details", "--action", "Merge it", "--link", "MR|https://git.example.test/1", "--link", "CI | https://ci.example.test/2",
      "--due", "2027-01-05", "--key", "k1", "--conversationId", "c_1"]).args).toEqual({
      recipientId: "p_1", title: "Review the MR", body: "details", action: "Merge it", due: "2027-01-05", key: "k1", conversationId: "c_1",
      links: [{ label: "MR", url: "https://git.example.test/1" }, { label: "CI", url: "https://ci.example.test/2" }],
    });
    expect(buildCall(["check_todo", "td_1"])).toEqual({ name: "check_todo", args: { todoId: "td_1" } });
    expect(buildCall(["withdraw_todo", "td_1"])).toEqual({ name: "withdraw_todo", args: { todoId: "td_1" } });
  });
  it("D3667 slice 6 (Q197) [automapal-orcie-be]: maps create_room with no ids and the room-owner commands", () => {
    expect(buildCall(["create_room", "Design"]).args).toEqual({ title: "Design", agentIds: [] });
    expect(buildCall(["room_members"])).toEqual({ name: "room_members", args: {} });
    expect(buildCall(["room_members", "#design"]).args).toEqual({ room: "#design" });
    expect(buildCall(["manage_room", "#design", "add", "@scout"]).args).toEqual({ room: "#design", action: "add", who: "@scout" });
    expect(buildCall(["manage_room", "#design", "demote", "p_1"]).args).toEqual({ room: "#design", action: "demote", who: "p_1" });
    expect(buildCall(["manage_room", "#design", "approve", "inv_1"]).args).toEqual({ room: "#design", action: "approve", inviteId: "inv_1" });
    expect(buildCall(["manage_room", "#design", "reject", "inv_1"]).args).toEqual({ room: "#design", action: "reject", inviteId: "inv_1" });
  });
  it("explains usage instead of calling the tool when arguments are missing or wrong", () => {
    for (const bad of [["assign_todo", "p_1"], ["assign_todo", "p_1", "t", "--link", "no-bar"], ["assign_todo", "p_1", "t", "--link", "label|"], ["check_todo"], ["withdraw_todo"], ["check_todo", "td_1", "--x", "y"],
      ["remember"], ["recall"], ["read_room"], ["read_room", "#x", "--limit", "no"], ["send_message", "#x"], ["remind_me", "20m"], ["still_working", "soon"],
      ["ask_owner", "maybe", "t"], ["ask_owner", "decision"], ["check_request", "abc"], ["share_file"], ["hire_agent"], ["hire_agent", "x", "--cpus", "1"], ["set_agent_org"], ["create_room"], ["propose_plan"],
      ["room_members", "#a", "#b"], ["manage_room", "#a", "add"], ["manage_room", "#a", "kick", "x"], ["manage_room", "#a", "add", "x", "y"], ["manage_room", "#a", "add", "x", "--who", "y"],
      ["read_room", "--json", "[1]"], ["read_room", "--json", "not json"], ["remember", "--unknown"]]) {
      expect(usageErr(bad), bad.join(" ")).toMatch(/.+/);
    }
    expect(helpText()).toContain("remember \"<note>\"");
    expect(helpText()).toContain("read_room");
    expect(helpText()).toContain("vault_get");
  });
});

describe("#372 orcie-tool CLI process: calls /tool with the turn token", () => {
  const args = async (argv: string[], body: { ok?: boolean; result?: unknown; error?: string } = { ok: true, result: "saved" }, env: Record<string, string> = { ORCIE_TOOL_URL: "", ORCIE_TURN_TOKEN: "turn-1" }) => {
    const seen: Array<{ auth: string | undefined; body: unknown }> = [];
    const svc = createServer((req, res) => { let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => { seen.push({ auth: req.headers.authorization, body: JSON.parse(b) }); res.end(JSON.stringify(body)); }); });
    svc.listen(0, "127.0.0.1"); await once(svc, "listening");
    const url = `http://127.0.0.1:${(svc.address() as AddressInfo).port}/tool`;
    let out = "", err = "";
    try {
      const code = await main(argv, { ...env, ORCIE_TOOL_URL: env.ORCIE_TOOL_URL === "" ? url : env.ORCIE_TOOL_URL }, { out: (s) => (out += s), err: (s) => (err += s) });
      return { code, out, err, seen };
    } finally { svc.close(); }
  };
  it("posts {name, args} with the turn's bearer token and prints the result text (or the error and exit 1)", async () => {
    const ok = await args(["remember", "a fact"]);
    expect(ok.code).toBe(0); expect(ok.out).toBe("saved\n");
    expect(ok.seen[0]).toEqual({ auth: "Bearer turn-1", body: { name: "remember", args: { text: "a fact" } } });
    const bad = await args(["recall", "x"], { ok: false, error: "not allowed in this turn" });
    expect(bad.code).toBe(1); expect(bad.err).toContain("not allowed in this turn"); expect(bad.out).toBe("");
  });
  it("gives usage (exit 2), help (exit 0), and refuses to run without a turn token", async () => {
    expect((await args(["read_room"])).code).toBe(2);
    const help = await args(["--help"]);
    expect(help.code).toBe(0); expect(help.out).toContain("send_message"); expect(help.seen).toHaveLength(0);
    const one = await args(["remember", "--help"]);
    expect(one.code).toBe(0); expect(one.out).toContain('remember "<note>"');
    const noToken = await args(["remember", "x"], { ok: true, result: "x" }, { ORCIE_TOOL_URL: "", ORCIE_TURN_TOKEN: "" });
    expect(noToken.code).toBe(1); expect(noToken.err).toMatch(/not available/);
  });
});
