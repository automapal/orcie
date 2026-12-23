// #150 / #642 [automapal-orcie-fe-3]: skill and connector refusals are shown in the page's own words, keyed on the server's
// stable code (`refusedCode`, `code`, `reason`, contract agents.ts), so zh-CN never shows the server's English text when a code
// came with it. Without a known code the server's text is still shown.
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Api, ApiError, localMcpOf, localSkillsOf } from "../../src/api";
import { ConnectorsSection } from "../../src/ConnectorsSection";
import { setLocale } from "../../src/i18n";
import { SkillsSection } from "../../src/SkillsSection";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const skill = (name: string, extra: object = {}) => ({ name, source: { kind: "user" }, description: `${name} does things`, files: 3, bytes: 2048, ...extra });
const server = (name: string, extra: object = {}) => ({ name, transport: "http", host: `${name}.example.com`, envNames: [], headerNames: ["Authorization"], source: { kind: "user" }, ...extra });
const conn = (name: string) => ({ name, host: `${name}.example.com`, headers: { Authorization: { entry: "v_entry00001", bearer: true } }, tools: [{ name: "a" }], refreshedAt: "2026-12-22T10:00:00Z" });
const empty = { added: [], changed: [], removed: [] };

function fakeApi(handler: (method: string, url: string) => Response | undefined) {
  return new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url), method = init?.method ?? "GET";
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
    if (u === "/api/vault") return json({ entries: [{ id: "v_entry00001", service: "linear", account: "me@x", grantedTo: [], kind: "login" }] });
    return handler(method, u) ?? json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
}
async function refusalOf(body: object, status: number): Promise<ApiError> {
  const api = fakeApi(() => json(body, status));
  await api.session();
  return api.refreshMcpConnector("linear").then(() => { throw new Error("no refusal"); }, (e: unknown) => e as ApiError);
}

describe("#150 refusal codes: api", () => {
  it("keeps a listed refusedCode on skills and servers, and drops an unknown one", () => {
    const v = localSkillsOf({ skills: [skill("a", { refused: "more than 200 files", refusedCode: "too_many_files" }), skill("b", { refused: "x", refusedCode: "nope" })], picked: [], folders: [] });
    expect(v.skills.map((s) => s.refusedCode)).toEqual(["too_many_files", undefined]);
    const m = localMcpOf({ servers: [server("a", { refused: "x", refusedCode: "git" }), server("b", { refused: "x", refusedCode: "stdio" })], connectors: [] });
    expect(m.servers.map((s) => s.refusedCode)).toEqual(["git", undefined]);
  });

  it("keeps a listed reason on connector_refused and connector_failed, each from its own list", async () => {
    expect((await refusalOf({ error: "x", code: "connector_refused", reason: "sse" }, 409)).extra).toEqual({ refusedReason: "sse" });
    expect((await refusalOf({ error: "x", code: "connector_failed", reason: "timeout" }, 502)).extra).toEqual({ failedReason: "timeout" });
    expect((await refusalOf({ error: "x", code: "connector_failed", reason: "sse" }, 502)).extra).toBeUndefined();
    expect((await refusalOf({ error: "x", code: "connector_refused", reason: "timeout" }, 409)).extra).toBeUndefined();
  });
});

describe("#150 refusal codes: zh-CN", () => {
  it("skills: the picker and the 409 list use the code's words; the per-agent limit has no '*' name; no code shows the text", async () => {
    act(() => setLocale("zh-CN"));
    const api = fakeApi((m, u) => m === "GET"
      ? json({ skills: [skill("pdf"), skill("huge", { refused: "more than 200 files", refusedCode: "too_many_files" })], picked: [], folders: [], ...(u.includes("name=") ? { diff: empty } : {}) })
      : json({ error: "refused", code: "skills_refused", refused: [
        { name: "pdf", reason: "more than 5 MB", code: "too_large" }, { name: "*", reason: "more than 50 skills", code: "too_many_skills" }, { name: "old", reason: "server words" }] }, 409));
    await api.session();
    render(<SkillsSection api={api} agentId="a1" name="Ada" />);
    expect(await screen.findByTestId("skill-refused")).toHaveTextContent("无法复制：文件太多");
    expect(screen.getByTestId("skill-refused")).not.toHaveTextContent("more than");
    fireEvent.click(screen.getAllByTestId("skill-pick")[0]!);
    fireEvent.click(screen.getByTestId("skills-review-open"));
    fireEvent.click(await screen.findByTestId("skills-confirm"));
    const items = within(await screen.findByTestId("skills-refused")).getAllByRole("listitem").map((li) => li.textContent);
    expect(items).toEqual(["pdf：体积太大", "为一个智能体选的技能太多。取消勾选一些后再试。", "old：server words"]);
  });

  it("connectors: a refused server, a 409 connector_refused and a 502 connector_failed use the code's words", async () => {
    act(() => setLocale("zh-CN"));
    const answers = [json({ error: "x", code: "connector_failed", reason: "timeout" }, 502), json({ error: "x", code: "connector_refused", reason: "sse" }, 409)];
    const api = fakeApi((m) => m === "GET"
      ? json({ servers: [server("bad", { refused: "command must be npx, uvx, uv, node or python", refusedCode: "command_unknown", transport: "stdio", headerNames: [] }), server("linear")], connectors: [conn("linear")] })
      : m === "POST" ? answers.shift() : undefined);
    await api.session();
    render(<ConnectorsSection api={api} agentId="a1" name="Ada" />);
    const rows = await screen.findAllByTestId("connector");
    expect(within(rows[0]!).getByTestId("connector-refused")).toHaveTextContent("不能使用：命令必须是 npx、uvx、uv、node 或 python");
    fireEvent.click(within(rows[1]!).getByTestId("connector-refresh"));
    expect(await within(rows[1]!).findByTestId("connector-error")).toHaveTextContent("服务器响应超时。请再试一次。");
    fireEvent.click(within(rows[1]!).getByTestId("connector-refresh"));
    expect(await within(rows[1]!).findByText(/这个服务器不能在这里使用：暂不支持旧的 SSE 传输方式/)).toBeTruthy();
  });

  it("connectors: secrets_needed says so and opens the header mapping", async () => {
    act(() => setLocale("zh-CN"));
    const api = fakeApi((m) => m === "GET" ? json({ servers: [server("linear")], connectors: [conn("linear")] })
      : m === "POST" ? json({ error: "x", code: "secrets_needed" }, 409) : undefined);
    await api.session();
    render(<ConnectorsSection api={api} agentId="a1" name="Ada" />);
    const row = (await screen.findAllByTestId("connector"))[0]!;
    fireEvent.click(within(row).getByTestId("connector-refresh"));
    expect(await within(row).findByTestId("connector-error")).toHaveTextContent("这个连接器现在指向另一个服务器。");
    expect(within(row).getByTestId("connector-map")).toBeTruthy();
  });

  it("connectors: a local connector's 502 with a reason uses the reason's words, not the generic container text", async () => {
    act(() => setLocale("zh-CN"));
    const local = { name: "acme", host: "", transport: "stdio", command: "npx", args: ["-y", "@acme/mcp"], headers: {}, env: { API_KEY: { entry: "v_entry00001" } }, tools: [{ name: "a" }], refreshedAt: "2026-12-22T10:00:00Z" };
    const api = fakeApi((m) => m === "GET" ? json({ servers: [], connectors: [local] })
      : m === "POST" ? json({ error: "x", code: "connector_failed", reason: "sidecar_unavailable" }, 502) : undefined);
    await api.session();
    render(<ConnectorsSection api={api} agentId="a1" name="Ada" />);
    const row = (await screen.findAllByTestId("connector"))[0]!;
    fireEvent.click(within(row).getByTestId("connector-refresh"));
    expect(await within(row).findByTestId("connector-error")).toHaveTextContent("智能体的连接器辅助进程没有运行，也无法启动。请稍后再试。");
  });
});
