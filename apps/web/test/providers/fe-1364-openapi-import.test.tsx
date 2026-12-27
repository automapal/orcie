// #1364 slice 6 [automapal-orcie-frontend] (docs/design/agent-skills-mcp.md §10): Settings → Connectors → "Import from OpenAPI".
// The owner gives a spec URL; Orcie reads it (POST /api/mcp-connectors/openapi/parse), the owner picks one usable server and the
// operations, imports them (POST /api/mcp-connectors with `openapi`) and sees each tool's read/write label. The server's
// refusals (bad_base_url, bad_spec with its reason, bad_ops) are shown in plain words on the field they are about.
// en + zh-CN, 390 + 1280. The server side (slice 5, #1409) is mocked.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale, t } from "../../src/i18n";
import { Api } from "../../src/api";
import { ConnectorsSettingsSection } from "../../src/ConnectorsSettingsSection";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const configRow = { name: "linear", host: "mcp.linear.app", headers: {}, tools: [{ name: "search" }], refreshedAt: "2026-12-22T10:00:00Z", source: "config" };
const SPEC = "https://api.example.com/openapi.json";
const parsed = {
  title: "Pets", version: "1.2.0", specHash: "h1", queryApiKeys: ["api_key"],
  servers: [
    { url: "http://api.example.com", usable: false, reason: "not https" },
    { url: "https://api.example.com/v1", usable: true },
  ],
  operations: [
    { tool: "list_pets", method: "GET", path: "/pets", label: "read", description: "List pets", dropped: [] },
    { tool: "create_pet", method: "POST", path: "/pets", label: "write", dropped: [{ name: "X-Trace", in: "header", reason: "header" }] },
    { tool: "upload_photo", method: "POST", path: "/pets/{id}/photo", label: "write", unsupported: "body is not JSON", dropped: [] },
    { tool: "get_pet", method: "GET", path: "/pets/{id}", label: "read", dropped: [] },
  ],
};

type Call = { method: string; url: string; body?: unknown };
function server(answer: (c: Call) => Response | undefined = () => undefined) {
  const calls: Call[] = [];
  let rows: unknown[] = [configRow];
  const api = new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url), method = init?.method ?? "GET";
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
    if (u === "/api/agents") return json({ agents: [] });
    if (u === "/api/local/mcp") return json({ servers: [], connectors: rows });
    if (u.startsWith("/api/vault")) return json({ entries: [] });
    // #1440: the installed plugins block below the list reads /api/plugins on its own; these tests look at the connectors calls only.
    if (u.startsWith("/api/plugins")) return json({ error: "missing" }, 404);
    const c: Call = { method, url: u, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) };
    calls.push(c);
    const a = answer(c);
    if (a) return a;
    if (method === "POST" && u === "/api/mcp-connectors/openapi/parse") return json(parsed);
    if (method === "POST" && u === "/api/mcp-connectors") {
      const b = c.body as { name: string; openapi: { ops: string[] } };
      // As slice 5 answers: the tools carry no label; the page takes it from the spec it read.
      const row = { name: b.name, host: "api.example.com", headers: {}, tools: b.openapi.ops.map((name) => ({ name })), refreshedAt: "2026-12-26T10:00:00Z", source: "openapi", auth: { kind: "none" } };
      rows = [...rows, row];
      return json({ ...row, dropped: [] }, 201);
    }
    return json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
  return { api, calls };
}

const narrow = () => vi.stubGlobal("matchMedia", (q: string) => ({ matches: q === "(max-width: 900px)", media: q, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
afterEach(() => { vi.unstubAllGlobals(); act(() => setLocale("en")); });

async function open(api: Api) {
  await api.session();
  render(<ConnectorsSettingsSection api={api} onSignedOut={() => undefined} />);
  await screen.findAllByTestId("connectors-settings-row");
}
const type = (testid: string, value: string) => fireEvent.change(screen.getByTestId(testid), { target: { value } });
const press = (el: HTMLElement) => { act(() => el.focus()); fireEvent.click(el); };
const opRow = (tool: string) => screen.getAllByTestId("mcp-openapi-op").find((r) => r.getAttribute("data-tool") === tool)!;
const tick = (tool: string) => fireEvent.click(within(opRow(tool)).getByRole("checkbox"));

async function readSpec(api: Api) {
  await open(api);
  // #1464 [automapal-orcie-fe-3]: one "Add a plugin by address" entry; OpenAPI is its second format.
  const btn = screen.getByTestId("connectors-settings-add");
  expect(btn).toHaveTextContent(t("connectors.endpoint.add"));
  press(btn);
  press(await screen.findByTestId("plugin-format-openapi"));
  await screen.findByTestId("mcp-openapi-form");
  await waitFor(() => expect(screen.getByTestId("plugin-format-openapi")).toHaveFocus());
  type("mcp-openapi-name", "pets");
  type("mcp-openapi-url", SPEC);
  press(screen.getByTestId("mcp-openapi-read"));
}

describe.each([["en", 1280], ["zh-CN", 1280], ["en", 390], ["zh-CN", 390]] as const)("#1364 Import from OpenAPI (%s, %ipx)", (locale, width) => {
  const setup = () => { act(() => setLocale(locale)); if (width === 390) narrow(); };

  it("reads the spec, picks the one usable server and the operations, imports them and shows each tool's read/write label", async () => {
    setup();
    const { api, calls } = server();
    await readSpec(api);
    const heading = await screen.findByTestId("mcp-openapi-spec");
    expect(heading).toHaveTextContent("Pets 1.2.0");
    await waitFor(() => expect(heading).toHaveFocus());
    expect(calls[0]).toEqual({ method: "POST", url: "/api/mcp-connectors/openapi/parse", body: { url: SPEC } });

    // The http server can't be picked and says why; the only usable one is picked already.
    const servers = screen.getAllByTestId("mcp-openapi-server");
    expect(within(servers[0]!).getByRole("radio")).toBeDisabled();
    expect(within(servers[0]!).getByTestId("mcp-openapi-server-why")).toHaveTextContent(t("connectors.openapi.serverUnusable", { reason: "not https" }));
    expect(within(servers[1]!).getByRole("radio")).toBeChecked();

    // Each operation shows its label; the one that can't be imported is disabled and says why.
    expect(within(opRow("list_pets")).getByTestId("mcp-openapi-label")).toHaveAttribute("data-label", "read");
    expect(within(opRow("list_pets")).getByTestId("mcp-openapi-label")).toHaveTextContent(t("connectors.openapi.label.read"));
    expect(within(opRow("create_pet")).getByTestId("mcp-openapi-label")).toHaveTextContent(t("connectors.openapi.label.write"));
    expect(within(opRow("upload_photo")).getByRole("checkbox")).toBeDisabled();
    expect(within(opRow("upload_photo")).getByTestId("mcp-openapi-op-why")).toHaveTextContent(t("connectors.openapi.opUnsupported", { reason: "body is not JSON" }));
    expect(within(opRow("create_pet")).getByTestId("mcp-openapi-op-dropped")).toHaveTextContent("X-Trace");
    expect(screen.getByTestId("mcp-openapi-query-keys")).toHaveTextContent("api_key");

    // Picked out of order; sent in the spec's order.
    tick("get_pet"); tick("create_pet"); tick("list_pets");
    expect(screen.getByTestId("mcp-openapi-count")).toHaveTextContent(t("connectors.openapi.count", { n: 3, max: 100, all: 3 }));
    const imp = screen.getByTestId("mcp-openapi-import");
    expect(imp).toHaveTextContent(t("connectors.openapi.import", { n: 3 }));
    press(imp);
    const done = await screen.findByTestId("mcp-openapi-done");
    expect(calls.at(-1)).toEqual({ method: "POST", url: "/api/mcp-connectors", body: {
      name: "pets", openapi: { url: SPEC, baseUrl: "https://api.example.com/v1", ops: ["list_pets", "create_pet", "get_pet"] }, auth: { kind: "none" },
    } });
    expect(done).toHaveTextContent(t("connectors.openapi.done", { name: "pets", n: 3 }));
    await waitFor(() => expect(done).toHaveFocus());
    const labels = Object.fromEntries(screen.getAllByTestId("mcp-openapi-tool").map((r) => [r.getAttribute("data-tool"), within(r).getByTestId("mcp-openapi-label").getAttribute("data-label")]));
    expect(labels).toEqual({ list_pets: "read", create_pet: "write", get_pet: "read" });

    press(screen.getByTestId("mcp-openapi-close"));
    const note = await screen.findByTestId("connectors-settings-note");
    expect(note).toHaveTextContent(t("connectors.openapi.added", { name: "pets", n: 3 }));
    await waitFor(() => expect(screen.getAllByTestId("connectors-settings-row").map((r) => r.getAttribute("data-name"))).toEqual(["linear", "pets"]));
  });

  it("asks for at least one operation before sending anything", async () => {
    setup();
    const { api, calls } = server();
    await readSpec(api);
    await screen.findByTestId("mcp-openapi-spec");
    press(screen.getByTestId("mcp-openapi-import"));
    expect(await screen.findByTestId("mcp-openapi-ops-error")).toHaveTextContent(t("connectors.openapi.err.pickOps"));
    expect(calls.filter((c) => c.url === "/api/mcp-connectors")).toHaveLength(0);
  });

  it("bad_base_url is shown in plain words on the server picker", async () => {
    setup();
    const { api } = server((c) => c.url === "/api/mcp-connectors" ? json({ error: "the base URL must be one of the spec's usable servers", code: "bad_base_url" }, 400) : undefined);
    await readSpec(api);
    await screen.findByTestId("mcp-openapi-spec");
    tick("list_pets");
    press(screen.getByTestId("mcp-openapi-import"));
    const err = await screen.findByTestId("mcp-openapi-server-error");
    expect(err).toHaveTextContent(t("connectors.openapi.err.baseUrl"));
    expect(err.textContent).not.toContain("bad_base_url");
    await waitFor(() => expect(screen.getByTestId("mcp-openapi-servers")).toHaveFocus());
    expect(screen.getByTestId("mcp-openapi-servers")).toHaveAttribute("aria-describedby", err.id);
  });

  it("bad_spec says what is wrong with the spec on the URL field", async () => {
    setup();
    const { api } = server((c) => c.url.endsWith("/parse") ? json({ error: "external $ref", code: "bad_spec", reason: "external_ref" }, 400) : undefined);
    await readSpec(api);
    const err = await screen.findByTestId("mcp-openapi-url-error");
    expect(err).toHaveTextContent(t("connectors.openapi.err.spec.external_ref"));
    await waitFor(() => expect(screen.getByTestId("mcp-openapi-url")).toHaveFocus());
    expect(screen.queryByTestId("mcp-openapi-spec")).toBeNull();
  });

  // The server reads YAML specs too (#1409), so the hint and the parse errors must not say JSON only.
  it("the URL hint says JSON or YAML", async () => {
    setup();
    const { api } = server();
    await open(api);
    press(screen.getByTestId("connectors-settings-add"));
    press(await screen.findByTestId("plugin-format-openapi"));
    await screen.findByTestId("mcp-openapi-form");
    const hint = document.getElementById(screen.getByTestId("mcp-openapi-url").getAttribute("aria-describedby")!.split(" ").find((i) => i.endsWith("-url-hint"))!)!;
    expect(hint).toHaveTextContent(/JSON/);
    expect(hint).toHaveTextContent(/YAML/);
  });

  it.each([["bad_syntax", /JSON.*YAML/], ["yaml_unsupported", /&.*\*.*!.*JSON/]] as const)("bad_spec %s names YAML and what it can't read", async (reason, words) => {
    setup();
    const { api } = server((c) => c.url.endsWith("/parse") ? json({ error: "no", code: "bad_spec", reason }, 400) : undefined);
    await readSpec(api);
    const err = await screen.findByTestId("mcp-openapi-url-error");
    expect(err).toHaveTextContent(t(`connectors.openapi.err.spec.${reason}`));
    expect(err.textContent).toMatch(words);
  });

  it("bad_ops says how many may be picked", async () => {
    setup();
    const { api } = server((c) => c.url === "/api/mcp-connectors" ? json({ error: "too many", code: "bad_ops", reason: "too_many_picked" }, 400) : undefined);
    await readSpec(api);
    await screen.findByTestId("mcp-openapi-spec");
    tick("list_pets");
    press(screen.getByTestId("mcp-openapi-import"));
    expect(await screen.findByTestId("mcp-openapi-ops-error")).toHaveTextContent(t("connectors.openapi.err.ops.too_many_picked", { max: 100 }));
  });
});

it("every connectors.openapi string is in zh-CN and differs from en where it is words", () => {
  const keys = ["connectors.openapi.open", "connectors.openapi.err.baseUrl", "connectors.openapi.err.spec.external_ref", "connectors.openapi.label.read", "connectors.openapi.label.write"] as const;
  const en = keys.map((k) => t(k));
  act(() => setLocale("zh-CN"));
  keys.forEach((k, i) => { expect(t(k)).not.toBe(k); expect(t(k)).not.toBe(en[i]); });
});
