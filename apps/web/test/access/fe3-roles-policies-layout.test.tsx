// @vitest-environment jsdom
// Lead #641: Roles & policies rows were an unstyled bulleted list and the resource picker ran off a phone screen. [automapal-orcie-fe-3]
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import type { Api } from "../../src/api";
import { RolesPoliciesSection } from "../../src/RolesPoliciesSection";
import type { Policy } from "../../src/contract";
import { setLocale } from "../../src/i18n";

const css = readFileSync(join(__dirname, "../../src/styles.css"), "utf8");
afterEach(() => { act(() => setLocale("en")); vi.restoreAllMocks(); });

const rows: Policy[] = [
  { principal: "role:member", effect: "allow", perm: "room.read", resource: "room:granted", builtin: true },
  { id: "pol_1", principal: "role:member", effect: "deny", perm: "room.post", resource: "room:r1" },
];
const fake = () => ({
  policies: vi.fn(async () => ({ policies: rows, version: 1 })),
  customRoles: vi.fn(async () => ({ custom: undefined })),
}) as unknown as Api;
const longTitle = "Shanghai support engineering escalations for the enterprise customers team";

describe("lead #641 Roles & policies layout", () => {
  it("each add-form label sits in one field box with its own select, above it", async () => {
    render(<RolesPoliciesSection api={fake()} onSignedOut={() => {}} rooms={[{ id: "r1", title: longTitle }]} />);
    const form = await screen.findByTestId("roles-policies-add");
    for (const id of ["roles-policies-add-perm", "roles-policies-add-resource", "roles-policies-add-effect"]) {
      const select = within(form).getByTestId(id);
      const field = select.parentElement!;
      expect(field.className).toBe("roles-add-field");
      const label = field.querySelector("label")!;
      expect(label.htmlFor).toBe(select.id);
      expect(field.firstElementChild).toBe(label);
      expect(field.children.length).toBe(2);
    }
  });

  it("built-in and stored rows stay named lists of items, one row per policy", async () => {
    render(<RolesPoliciesSection api={fake()} onSignedOut={() => {}} rooms={[{ id: "r1", title: "General" }]} />);
    const builtin = await screen.findByTestId("roles-policies-builtin");
    const stored = screen.getByTestId("roles-policies-stored");
    expect(screen.getByRole("list", { name: /built in/i })).toBe(builtin);
    expect(within(builtin).getAllByRole("listitem")).toHaveLength(1);
    expect(within(stored).getAllByRole("listitem")).toHaveLength(1);
  });

  it("styles: no bullets on the rows, and the pickers can't run past the form on a phone", () => {
    expect(css).toMatch(/\.roles-rows \{ list-style: none;/);
    expect(css).toMatch(/\.roles-rows > li \{ display: flex; flex-wrap: wrap;/);
    expect(css).toMatch(/\.roles-add-field \{ display: flex; flex-direction: column;[^}]*min-width: 0; max-width: 100%;/);
    expect(css).toMatch(/\.roles-add select \{ width: 16em; max-width: 100%; min-width: 0; text-overflow: ellipsis; \}/);
    expect(css).toContain("@media (max-width: 640px) {\n  .roles-add { display: grid; grid-template-columns: minmax(0, 1fr); }");
    expect(css).toMatch(/\.roles-add select, \.roles-add button \{ width: 100%; min-height: 44px; \}/);
  });
});
