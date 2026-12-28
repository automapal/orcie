// #196 [automapal-orcie-frontend]: the Audit log says what its list now shows in a polite status (after it opens, a filter, Load
// older), in the chosen language, and a filter picked while another area is still loading never shows that other area's rows.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Api } from "../../src/api";
import { AuditPage } from "../../src/AuditPage";
import type { AuditEntry } from "../../src/contract";
import { setLocale } from "../../src/i18n";

const entry = (id: number, kind = "room.updated"): AuditEntry => ({ id, at: "2026-12-04T10:00:00Z", kind, detail: "" });
const page = (api: Partial<Api>) => render(<AuditPage api={api as Api} onSignedOut={() => undefined} onOpenConversation={() => undefined}
  agentName={() => undefined} conversationTitle={() => undefined} />);
// PR 136 / #480 [automapal-orcie-fe-2]: the areas are one Show drop-down now, not a chip each.
const pick = (area: string) => fireEvent.change(screen.getByTestId("audit-filter"), { target: { value: area } });

afterEach(() => { setLocale("en"); });

describe("audit status (#196)", () => {
  it("says how many rows are shown, says nothing while loading, and says the empty line for an area with none", async () => {
    let release: (v: AuditEntry[]) => void = () => undefined;
    const audit = vi.fn((q: { kind?: string; before?: number }) =>
      q.kind === "browser." ? new Promise<AuditEntry[]>((r) => { release = r; })
        : Promise.resolve(q.before ? [entry(1)] : Array.from({ length: 100 }, (_, i) => entry(200 - i))));
    page({ audit });
    const status = screen.getByTestId("audit-status");
    expect(status).toHaveAttribute("role", "status");
    await waitFor(() => expect(status).toHaveTextContent("100 entries shown"));
    fireEvent.click(await screen.findByTestId("audit-more"));
    await waitFor(() => expect(status).toHaveTextContent("101 entries shown"));
    pick("browser.");
    await waitFor(() => expect(status).toBeEmptyDOMElement());
    await act(async () => { release([]); });
    expect(status).toHaveTextContent("Nothing recorded here yet.");
  });

  it("speaks zh-CN and counts one entry in the singular in English", async () => {
    setLocale("zh-CN");
    const { unmount } = page({ audit: vi.fn(async () => [entry(5)]) });
    await waitFor(() => expect(screen.getByTestId("audit-status")).toHaveTextContent("显示 1 条记录"));
    unmount();
    setLocale("en");
    page({ audit: vi.fn(async () => [entry(5)]) });
    await waitFor(() => expect(screen.getByTestId("audit-status")).toHaveTextContent(/^1 entry shown$/));
  });

  it("an area picked while another is loading shows only its own rows", async () => {
    const waits: Record<string, (v: AuditEntry[]) => void> = {};
    const audit = vi.fn((q: { kind?: string }) => new Promise<AuditEntry[]>((r) => { waits[q.kind ?? ""] = r; }));
    page({ audit });
    pick("agent.");
    await waitFor(() => expect(waits["agent."]).toBeDefined());
    await act(async () => { waits["agent."]!([entry(9, "agent.restarted")]); });
    await act(async () => { waits[""]!([entry(10, "room.updated"), entry(9, "agent.restarted")]); }); // the first read comes in last
    const rows = screen.getAllByTestId("audit-row");
    expect(rows.map((r) => r.dataset.kind)).toEqual(["agent.restarted"]);
    expect(screen.getByTestId("audit-status")).toHaveTextContent("1 entry shown");
  });
});
