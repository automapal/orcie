// a11y pass #344 (board #232) [automapal-orcie-fe-2]: ThreadPanel, OrgTreeList, UpdateNotice, InlineConfirm.
// Two defects found and fixed: the org tree's hierarchy was only an indent (a screen reader heard one flat list, WCAG 1.3.1),
// and the thread's parent message didn't wrap, so a long link scrolled the panel sideways at 390px (WCAG 1.4.10).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { OrgTreeList, withPeople } from "../../src/OrgTreeList";

type A = { id: string; name: string; org?: { manager?: string } };
const ag = (id: string, name: string, manager = ""): A => ({ id, name, org: { manager } });
const team = [ag("e", "Editor"), ag("w", "Writer", "e"), ag("c", "Copy", "e"), ag("d", "Deep", "c"), ag("a", "Analyst")];
const css = readFileSync(join(__dirname, "../../src/styles.css"), "utf8");
const rule = (sel: string) => css.match(new RegExp(`^${sel.replace(/[.[\]"=]/g, "\\$&")} \\{([^}]*)\\}`, "m"))?.[1] ?? "";

beforeEach(() => window.localStorage.clear());

describe("#344 OrgTreeList: who reports to whom is in the list structure, not just the indent", () => {
  it("each manager's reports are a list inside the manager's item", () => {
    const { container } = render(<OrgTreeList items={withPeople(team)} scope="p344" renderItem={(it) => <span>{it.name}</span>} />);
    const item = (name: string) => screen.getByText(name).closest("li")!;
    const managerOf = (name: string) => item(name).parentElement!.closest("li");
    expect(managerOf("Writer")).toBe(item("Editor"));
    expect(managerOf("Copy")).toBe(item("Editor"));
    expect(managerOf("Deep")).toBe(item("Copy"));
    expect(managerOf("Editor")).toBeNull();
    expect(managerOf("Analyst")).toBeNull();
    // every nested group is a real list of list items, and the top list holds only the top level
    const top = container.querySelector(".org-tree-list")!;
    expect([...top.children].map((li) => li.querySelector(".tree-item")!.textContent)).toEqual(["Analyst", "Editor"]);
    for (const ul of top.querySelectorAll("ul")) for (const li of ul.children) expect(li.tagName).toBe("LI");
  });
  it("a person is bold on their own line only, not on every agent under them", () => {
    expect(css).toMatch(/\.org-tree-list \.tree-li\[data-kind="person"\] > \.tree-row > \.tree-item \{ font-weight: 600; \}/);
    expect(css).not.toMatch(/\.tree-li\[data-kind="person"\] \.tree-item \{/);
  });
});

describe("#344 ThreadPanel: the parent message wraps", () => {
  it("a long link or word in the parent breaks instead of scrolling the panel sideways", () => {
    expect(rule(".thread-parent")).toMatch(/overflow-wrap: anywhere/);
  });
});
