import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { pageIsStale, runningVersion, versionLine } from "../src/version";

const C1 = "1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const C2 = "2222222bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

describe("which Orcie runs (owner)", () => {
  it("reads a release, a clone and a bare dev server", () => {
    expect(runningVersion("0.0.52", `0.0.52+${C1}`)).toEqual({ version: "0.0.52", commit: C1, release: true });
    expect(runningVersion("0.0.0", `dev+${C1}`)).toEqual({ version: "0.0.0", commit: C1, release: false });
    expect(runningVersion("0.0.0", "dev")).toEqual({ version: "0.0.0", commit: "", release: false });
    expect(runningVersion(undefined, undefined)).toBeUndefined();
    expect(runningVersion("0.0.52", "0.0.52+not-a-commit")?.commit).toBe("");
  });
  it("says it in one short line", () => {
    expect(versionLine(runningVersion("0.0.52", `0.0.52+${C1}`)!)).toBe("Orcie 0.0.52 (1111111)");
    expect(versionLine(runningVersion("0.0.0", `dev+${C1}`)!)).toBe("Orcie dev (1111111)");
    expect(versionLine(runningVersion("0.0.0", "dev")!)).toBe("Orcie dev");
  });
  it("calls the page stale only when both commits are known and differ", () => {
    const v = runningVersion("0.0.53", `0.0.53+${C2}`);
    expect(pageIsStale(v, C1)).toBe(true);
    expect(pageIsStale(v, C2)).toBe(false);
    expect(pageIsStale(v, C2.slice(0, 7))).toBe(false);
    expect(pageIsStale(v, "")).toBe(false);
    expect(pageIsStale(runningVersion("0.0.0", "dev"), C1)).toBe(false);
    expect(pageIsStale(undefined, C1)).toBe(false);
  });
  it("shows the line in the sidebar footer, and it opens Settings", async () => {
    const { Sidebar } = await import("../src/Sidebar");
    const onOpenVersion = vi.fn();
    render(<Sidebar conversations={[]} selectedId={undefined} onSelect={() => undefined} version={runningVersion("0.0.52", `0.0.52+${C1}`)} onOpenVersion={onOpenVersion} />);
    expect(screen.getByTestId("sidebar-footer")).toHaveTextContent("Orcie 0.0.52 (1111111)");
    fireEvent.click(screen.getByTestId("version-line"));
    expect(onOpenVersion).toHaveBeenCalled();
  });
  it("shows no version line when the session has none (members, before the second factor)", async () => {
    const { Sidebar } = await import("../src/Sidebar");
    render(<Sidebar conversations={[]} selectedId={undefined} onSelect={() => undefined} />);
    expect(screen.queryByTestId("version-line")).toBeNull();
  });
  it("Settings has an About section with the version and the server commit", async () => {
    const { SettingsPage } = await import("../src/SettingsPage");
    const api = { authMethods: vi.fn(async () => ({ google: false })), people: vi.fn(async () => []), providers: vi.fn(async () => []), pairings: vi.fn(async () => []) };
    render(<SettingsPage api={api as never} onSignedOut={vi.fn()} linkPending={false} running={runningVersion("0.0.52", `0.0.52+${C1}`)} />);
    expect(screen.getByTestId("about-version")).toHaveTextContent("0.0.52");
    expect(screen.getByTestId("about-commit")).toHaveTextContent("1111111");
    expect(screen.getByTestId("about-commit")).toHaveAttribute("title", C1);
    expect(screen.queryByTestId("about-stale")).toBeNull(); // this page's commit is unknown in tests, so never stale
  });
});

describe("api.status", () => {
  it("takes two short strings and nothing else", async () => {
    const { Api } = await import("../src/api");
    const answer = (b: unknown) => new Api({ fetch: (async () => new Response(JSON.stringify(b), { status: 200, headers: { "Content-Type": "application/json" } })) as unknown as typeof fetch });
    expect(await answer({ version: "0.0.52", build: `0.0.52+${C1}` }).status()).toEqual({ version: "0.0.52", build: `0.0.52+${C1}` });
    expect(await answer({ version: 52, build: "x" }).status()).toBeUndefined();
    expect(await answer({ version: "x".repeat(41), build: "x" }).status()).toBeUndefined();
  });
});
