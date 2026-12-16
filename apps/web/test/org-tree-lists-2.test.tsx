// Owner request (2026-12-16, widened): the rest of the agent lists follow the org chart. Author: automapal-frontend-dev
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentView } from "@orcie/contract";
import { AgentPicker } from "../src/AgentPicker";
import { AgentsSudoSection } from "../src/AgentsSudoSection";
import type { Api } from "../src/api";
import { HireForm } from "../src/HireForm";
import { orgOptions } from "../src/OrgTreeList";

const team = [
  { id: "w", name: "Writer", status: "idle", org: { manager: "e" } }, { id: "e", name: "Editor", status: "idle", org: { manager: "" } },
  { id: "a", name: "Analyst", status: "idle", org: { manager: "" } }, { id: "c", name: "copy", status: "idle", org: { manager: "e" } },
];
const lines = (root: HTMLElement = document.body) => [...root.querySelectorAll<HTMLElement>(".org-tree-list > li")].map((li) => `${"  ".repeat(Number(li.dataset["depth"]))}${(li.querySelector(".tree-item .grow") ?? li.querySelector(".tree-item"))!.textContent!.trim()}`);
beforeEach(() => window.localStorage.clear());

describe("orgOptions: a select in the tree's order", () => {
  it("indents each option by depth with non-breaking spaces, names sorted within a level", () => {
    expect(orgOptions(team).map((o) => o.label)).toEqual(["Analyst", "Editor", "\u00a0\u00a0\u00a0copy", "\u00a0\u00a0\u00a0Writer"]);
  });
});

describe("AgentPicker (create a room, a room's agents)", () => {
  it("lists the tree with a fold per manager; a ticked agent shows through a fold; a filter match always shows", () => {
    const { rerender } = render(<AgentPicker agents={team} checked={(id) => id === "w"} onToggle={vi.fn()} testId="pick" idPrefix="p" />);
    expect(lines()).toEqual(["Analyst", "Editor", "  copy", "  Writer"]);
    fireEvent.click(screen.getByRole("button", { name: "Hide the 2 agents under Editor" }));
    expect(lines()).toEqual(["Analyst", "Editor", "  Writer"]); // Writer is ticked
    rerender(<AgentPicker agents={team} checked={() => false} onToggle={vi.fn()} testId="pick" idPrefix="p" />);
    expect(lines()).toEqual(["Analyst", "Editor"]);
  });
  it("while filtering, a fold hides no match", () => {
    window.localStorage.setItem("orcie.orgtree.folds", JSON.stringify({ "p:e": true }));
    const many = Array.from({ length: 9 }, (_, i) => ({ id: `x${i}`, name: `x${i}`, status: "idle", org: { manager: "e" } }));
    render(<AgentPicker agents={[...team, ...many]} checked={() => false} onToggle={vi.fn()} testId="pick" idPrefix="p" />);
    expect(lines()).toEqual(["Analyst", "Editor"]);
    fireEvent.change(screen.getByTestId("p-filter"), { target: { value: "cop" } });
    expect(lines()).toEqual(["copy"]); // its manager didn't match, so it stands at the top of the narrowed tree
  });
});

describe("Settings → Agents (sudo)", () => {
  it("lists the agents as the tree", async () => {
    const ag = (id: string, name: string, manager = "") => ({ id, name, kind: "container", sudo: false, org: { manager, team: "", responsibilities: "" } }) as unknown as AgentView;
    const api = { agents: vi.fn(async () => [ag("b", "Bea", "l"), ag("l", "Lead"), ag("z", "Ann")]), setAgentSudo: vi.fn(), vaultList: vi.fn(async () => []) } as unknown as Api;
    render(<AgentsSudoSection api={api} onSignedOut={() => undefined} vault />);
    const list = await screen.findByTestId("sudo-agents");
    expect(lines(list)).toEqual(["AnnNo sudo", "LeadNo sudo", "  BeaNo sudo"]);
    expect(within(list).getByTestId("sudo-Bea")).toBeTruthy();
  });
  it("a folded manager never hides an agent with sudo on (QA)", async () => {
    window.localStorage.setItem("orcie.orgtree.folds", JSON.stringify({ "sudo:l": true }));
    const ag = (id: string, name: string, manager = "", sudo = false) => ({ id, name, kind: "container", sudo, org: { manager, team: "", responsibilities: "" } }) as unknown as AgentView;
    const api = { agents: vi.fn(async () => [ag("b", "Bea", "l", true), ag("c", "Cy", "l"), ag("l", "Lead")]), setAgentSudo: vi.fn(), vaultList: vi.fn(async () => []) } as unknown as Api;
    render(<AgentsSudoSection api={api} onSignedOut={() => undefined} vault />);
    const list = await screen.findByTestId("sudo-agents");
    expect(lines(list)).toEqual(["LeadNo sudo", "  BeaSudo on: can't use passwords"]); // Cy stays folded
  });
});

describe("Hire: Reports to", () => {
  it("offers You, then the agents in the tree's order, indented", () => {
    render(<HireForm side agents={team} takenNames={[]} loadProviders={async () => []} onDone={vi.fn()} onSkip={vi.fn()} onCancel={vi.fn()} />);
    const opts = [...(screen.getByTestId("hire-manager") as HTMLSelectElement).options].map((o) => [o.value, o.textContent]);
    expect(opts).toEqual([["", "You"], ["Analyst", "Analyst"], ["Editor", "Editor"], ["copy", "\u00a0\u00a0\u00a0copy"], ["Writer", "\u00a0\u00a0\u00a0Writer"]]);
  });
});
