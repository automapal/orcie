import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ChatHeader } from "../../src/ChatHeader";
import { normalizeAgent } from "../../src/api";
import { browserProblem, isAgentBrowserStatus } from "../../src/browser-status";
import { applyEvent, initialState } from "../../src/stream-state";
import type { AgentView } from "../../src/contract";

// D58(d) / D62: the page shows why an agent's browser can't be used, in fixed words, from AgentView.browserStatus or the agent event.
const conv = { id: "dm1", kind: "dm", title: "Ada" } as never;
const agent = (extra: object) => ({ name: "Ada", status: "idle", model: "sonnet", ...extra }) as never;

describe("agent browser status", () => {
  it("keeps only the contract's values", () => {
    for (const v of ["off", "stopped", "running", "wrong_profile", "start_failed", "no_capacity"]) expect(isAgentBrowserStatus(v)).toBe(true);
    for (const v of ["", "Running", "crashed", 1, null, undefined, {}]) expect(isAgentBrowserStatus(v)).toBe(false);
    const base = { id: "a1", name: "Ada", status: "idle", model: "sonnet" } as unknown as AgentView;
    expect(normalizeAgent({ ...base, browserStatus: "wrong_profile" } as AgentView).browserStatus).toBe("wrong_profile");
    expect(normalizeAgent({ ...base, browserStatus: "<b>pwned</b>" } as unknown as AgentView).browserStatus).toBeUndefined();
  });
  it("has fixed words only for the three states that stop the browser", () => {
    expect(browserProblem("wrong_profile")).toBe("The browser is off: its security profile isn't loaded on this computer.");
    expect(browserProblem("start_failed")).toBe("The browser didn't start. It will try again next time.");
    expect(browserProblem("no_capacity")).toBe("No room for another browser right now; it will start when one frees up.");
    for (const s of ["off", "stopped", "running", undefined] as const) expect(browserProblem(s)).toBeUndefined();
  });
  it("the header shows the note for a problem (owner only) and a Browser tag while it runs", () => {
    const { rerender } = render(<ChatHeader conversation={conv} agent={agent({ browserStatus: "wrong_profile" })} working={false} isOwner />);
    expect(screen.getByTestId("browser-status-note")).toHaveTextContent("security profile isn't loaded");
    expect(screen.getByTestId("conversation-status")).toHaveTextContent("Idle"); // the agent itself still answers
    for (const st of ["wrong_profile", "start_failed", "no_capacity"]) {
      rerender(<ChatHeader conversation={conv} agent={agent({ browserStatus: st })} working={false} />); // a member
      expect(screen.queryByTestId("browser-status-note"), st).toBeNull();
    }
    rerender(<ChatHeader conversation={conv} agent={agent({ browserStatus: "running" })} working={false} />);
    expect(screen.queryByTestId("browser-status-note")).toBeNull();
    expect(screen.getByTestId("browser-running-tag")).toHaveTextContent("Browser");
    rerender(<ChatHeader conversation={conv} agent={agent({ browserStatus: "stopped" })} working={false} />);
    expect(screen.queryByTestId("browser-status-note")).toBeNull();
    expect(screen.queryByTestId("browser-running-tag")).toBeNull();
  });
  it("an agent event updates it, and an unknown value is ignored", () => {
    let s = initialState();
    s = applyEvent(s, { id: 1, type: "agent", agentId: "a1", status: "idle", browserStatus: "start_failed" } as never);
    expect(s.agentBrowser?.["a1"]).toBe("start_failed");
    s = applyEvent(s, { id: 2, type: "agent", agentId: "a1", status: "idle", browserStatus: "nonsense" } as never);
    expect(s.agentBrowser?.["a1"]).toBe("start_failed");
    s = applyEvent(s, { id: 3, type: "agent", agentId: "a1", status: "idle", browserStatus: "stopped" } as never);
    expect(s.agentBrowser?.["a1"]).toBe("stopped");
  });
});
