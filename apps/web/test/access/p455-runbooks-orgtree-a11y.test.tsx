// #455 [automapal-orcie-fe-4] RunbooksPanel and OrgTreeList a11y, in English and 简体中文: each runbook's open button is described
// by its size and update time; a new runbook's name says it is required; the editor is busy while a runbook loads; the delete
// ask is named by its own words (no second copy in an aria-label); an open fold's toggle points at the list of reports it shows.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Api } from "../../src/api";
import type { Runbook, RunbookSummary } from "../../src/contract";
import { setLocale, t } from "../../src/i18n";
import { OrgTreeList, withPeople } from "../../src/OrgTreeList";
import { RunbooksPanel } from "../../src/RunbooksPanel";

const ISO = "2026-12-18T10:00:00Z";
const summary = (name: string): RunbookSummary => ({ name, bytes: 5, updatedAt: ISO });
const book = (name: string, text: string): Runbook => ({ name, text, bytes: text.length, updatedAt: ISO });
const panel = (api: Partial<Api>) => render(<RunbooksPanel api={api as Api} agentId="a1" name="Ada" onSignedOut={() => undefined} />);
const description = (el: HTMLElement) => (el.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean)
  .map((id) => document.getElementById(id)?.textContent ?? "").join(" ");

type A = { id: string; name: string; org?: { manager?: string } };
const ag = (id: string, name: string, manager = ""): A => ({ id, name, org: { manager } });
const team = [ag("e", "Editor"), ag("w", "Writer", "e"), ag("c", "Copy", "e"), ag("a", "Analyst")];

beforeEach(() => window.localStorage.clear());
afterEach(() => { cleanup(); act(() => setLocale("en")); });

describe.each(["en", "zh-CN"] as const)("#455 runbooks and org tree a11y (%s)", (lang) => {
  beforeEach(() => { act(() => setLocale(lang)); });

  it("each open button is described by its size and update time", async () => {
    panel({ runbooks: vi.fn(async () => [summary("alpha"), summary("beta")]) });
    const opens = await screen.findAllByTestId("runbook-open");
    expect(opens).toHaveLength(2);
    for (const b of opens) {
      expect(description(b)).toContain(t("runbooks.bytes", { bytes: 5 }));
      expect(description(b)).toContain(t("runbooks.updated", { when: "" }).trim());
    }
    expect(opens[0]!.getAttribute("aria-describedby")).not.toBe(opens[1]!.getAttribute("aria-describedby"));
  });

  it("a new runbook's name is required", async () => {
    panel({ runbooks: vi.fn(async () => []) });
    fireEvent.click(await screen.findByTestId("runbook-new"));
    expect(screen.getByTestId("runbook-name")).toHaveAttribute("aria-required", "true");
  });

  it("the editor is busy while the runbook loads, and not once it is in", async () => {
    let done!: (r: Runbook) => void;
    panel({ runbooks: vi.fn(async () => [summary("deploy")]), runbook: vi.fn(() => new Promise<Runbook>((r) => { done = r; })) });
    fireEvent.click(await screen.findByTestId("runbook-open"));
    expect(screen.getByTestId("runbook-editor")).toHaveAttribute("aria-busy", "true");
    await act(async () => { done(book("deploy", "# Deploy")); });
    expect(screen.getByTestId("runbook-editor")).not.toHaveAttribute("aria-busy");
  });

  it("the delete ask is named by its own words, said once", async () => {
    panel({ runbooks: vi.fn(async () => [summary("deploy")]), runbook: vi.fn(async (_a: string, n: string) => book(n, "# Deploy")) });
    fireEvent.click(await screen.findByTestId("runbook-open"));
    fireEvent.click(await screen.findByTestId("runbook-delete"));
    const ask = screen.getByTestId("runbook-delete-ask");
    expect(ask).not.toHaveAttribute("aria-label");
    expect(ask).toHaveAccessibleName(t("runbooks.deleteAsk", { name: "deploy" }));
  });

  it("an open fold's toggle controls the list of reports it shows; a folded one controls nothing in the page", () => {
    render(<OrgTreeList items={withPeople(team)} scope="p455" renderItem={(it) => <span>{it.name}</span>} />);
    const toggle = screen.getByTestId("org-toggle");
    const sub = document.getElementById(toggle.getAttribute("aria-controls") ?? "");
    expect(sub).not.toBeNull();
    expect(sub!.tagName).toBe("UL");
    expect([...sub!.querySelectorAll(".tree-item")].map((e) => e.textContent)).toEqual(["Copy", "Writer"]);
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).not.toHaveAttribute("aria-controls");
    expect(toggle).toHaveAccessibleName(t("orgtree.show", { count: 2, name: "Editor" }));
  });
});
