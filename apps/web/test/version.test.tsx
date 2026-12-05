import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { parseVersion, versionText } from "../src/api";
import { Sidebar } from "../src/Sidebar";

// Owner's request: the UI shows which version is running.
describe("version", () => {
  it("reads the version and the commit from /api/status, and nothing that doesn't look right", () => {
    expect(parseVersion({ version: "0.0.53", build: "0.0.53+0d41ba1" })).toEqual({ version: "0.0.53", build: "0d41ba1" });
    expect(parseVersion({ version: "0.0.53", build: "dev" })).toEqual({ version: "0.0.53" });
    for (const s of [{ version: "0.0.0", build: "dev" }, { version: "<b>1</b>" }, { version: 5 }, {}, undefined]) expect(parseVersion(s as never)).toBeUndefined();
    expect(versionText({ version: "0.0.53", build: "0d41ba1" })).toBe("Orcie 0.0.53 (0d41ba1)");
  });
  it("the Account menu shows it at the bottom; with none known it shows nothing", () => {
    const { unmount } = render(<Sidebar conversations={[]} selectedId={undefined} onSelect={() => undefined} onSignOut={() => undefined} version={{ version: "0.0.53", build: "0d41ba1" }} />);
    fireEvent.click(screen.getByTestId("tools-more"));
    expect(screen.getByTestId("app-version").textContent).toBe("Orcie 0.0.53 (0d41ba1)");
    unmount();
    render(<Sidebar conversations={[]} selectedId={undefined} onSelect={() => undefined} onSignOut={() => undefined} />);
    fireEvent.click(screen.getByTestId("tools-more"));
    expect(screen.queryByTestId("app-version")).toBeNull();
  });
});
