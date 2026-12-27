// #750 follow-up: skill descriptions get the same More/Less toggle as connector tools (keyboard + touch), and the connector
// "Command:" label has no extra space after the full-width colon in 简体中文. [automapal-orcie-fe-3]
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Api } from "../../src/api";
import { labelGap } from "../../src/ClipText";
import { ConnectorsSection } from "../../src/ConnectorsSection";
import { SkillsSection } from "../../src/SkillsSection";
import { setLocale } from "../../src/i18n";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const LONG = `${"Fills in PDF forms, merges files and pulls tables out of scanned pages, ".repeat(3)}then saves the result.`;
const skills = [
  { name: "pdf", source: { kind: "user" }, description: LONG, files: 3, bytes: 2048 },
  { name: "docx", source: { kind: "user" }, description: "Edits Word files.", files: 1, bytes: 512 },
];
function fakeApi(handler: (url: string) => Response | undefined) {
  return new Api({ fetch: (async (url: string | URL | Request) => {
    const u = String(url);
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
    if (u === "/api/vault") return json({ entries: [] });
    return handler(u) ?? json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
}
afterEach(() => { act(() => setLocale("en")); });

describe.each([["en", "More", "Less", "Command: npx -y notes"], ["zh-CN", "展开", "收起", "命令：npx -y notes"]] as const)("#750 skills + command label (%s)", (locale, more, less, command) => {
  it("a long skill description opens and closes with a named toggle; a short one shows in full with no toggle", async () => {
    act(() => setLocale(locale));
    const api = fakeApi((u) => u.startsWith("/api/local/skills") ? json({ skills, picked: [], folders: [], diff: { added: [], changed: [], removed: [] } }) : undefined);
    await api.session();
    render(<SkillsSection api={api} agentId="a1" name="Ada" />);
    const [long, short] = await screen.findAllByTestId("skill");
    expect(within(short!).getByTestId("skill-desc").textContent).toBe("Edits Word files.");
    expect(within(short!).queryByTestId("skill-desc-more")).toBeNull();
    // No hover-only tooltip: the toggle is the way to the full text.
    expect(within(long!).getByTestId("skill-desc").getAttribute("title")).toBeNull();

    const toggle = within(long!).getByTestId("skill-desc-more");
    expect(toggle.tagName).toBe("BUTTON");
    expect(toggle.getAttribute("type")).toBe("button");
    expect(toggle.textContent).toBe(more);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById(toggle.getAttribute("aria-describedby")!)?.textContent).toBe("pdf");
    const text = document.getElementById(toggle.getAttribute("aria-controls")!)!;
    expect(text.textContent).toMatch(/…$/);
    expect(text.textContent!.length).toBeLessThan(LONG.length);

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.textContent).toBe(less);
    expect(text.textContent).toBe(LONG);
    fireEvent.click(toggle);
    expect(text.textContent).toMatch(/…$/);
  });

  it("the local command reads with one gap after the label", async () => {
    act(() => setLocale(locale));
    const notes = { name: "notes", transport: "stdio", envNames: [], headerNames: [], source: { kind: "user" }, command: "npx", args: ["-y", "notes"] };
    const api = fakeApi((u) => u.startsWith("/api/local/mcp") ? json({ servers: [notes], connectors: [], picked: [] }) : undefined);
    await api.session();
    render(<ConnectorsSection api={api} agentId="a1" name="Ada" />);
    expect((await screen.findByTestId("connector-command")).textContent).toBe(command);
  });
});

describe("labelGap", () => {
  it("adds a space after an ASCII colon, none after a full-width one", () => {
    expect(labelGap("Command:")).toBe("Command: ");
    expect(labelGap("命令：")).toBe("命令：");
  });
});
