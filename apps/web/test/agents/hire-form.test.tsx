import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { HireForm, hirePrompt } from "../../src/HireForm";

describe("hire wizard", () => {
  it("writes one line per field, skipping empty ones and squashing whitespace", () => {
    expect(hirePrompt({ name: " Ada ", role: "Backend engineer", purpose: "Fix\\n  builds", team: "", managerName: "Bo", size: "large", notes: "" }))
      .toBe("Please hire an agent named Ada.\nRole: Backend engineer\nWhat it is for: Fix\\n builds\nReports to: Bo\nSize: Large · 4 CPUs, 8 GB");
    expect(hirePrompt({ name: "A", role: "r", purpose: "line one\nline two", team: "", managerName: "", size: "standard", notes: "" })).toContain("What it is for: line one line two");
  });
  it("needs a valid, unused name and a role; hands back the request", () => {
    const onDone = vi.fn();
    render(<HireForm agents={[{ id: "bo", name: "Bo" }]} takenNames={["Bo", "HR"]} onDone={onDone} onSkip={() => undefined} onCancel={() => undefined} />);
    const submit = screen.getByTestId("hire-submit");
    fireEvent.change(screen.getByTestId("hire-name"), { target: { value: "bo" } });
    expect(screen.getByTestId("hire-name-error")).toHaveTextContent("already has that name");
    fireEvent.change(screen.getByTestId("hire-name"), { target: { value: "a/b" } });
    expect(screen.getByTestId("hire-name-error")).toHaveTextContent("letters, digits");
    fireEvent.change(screen.getByTestId("hire-name"), { target: { value: "Cy" } });
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByTestId("hire-role"), { target: { value: "Designer" } });
    fireEvent.change(screen.getByTestId("hire-manager"), { target: { value: "Bo" } });
    fireEvent.click(submit);
    expect(onDone).toHaveBeenCalledWith("Please hire an agent named Cy.\nRole: Designer\nReports to: Bo\nSize: Standard · 2 CPUs, 4 GB");
  });
});

describe("Hire form explains a disabled submit", () => {
  it("names what is missing, and points to Just talk to HR", async () => {
    const { HireForm } = await import("../../src/HireForm");
    render(<HireForm agents={[]} takenNames={[]} loadProviders={async () => []} onDone={vi.fn()} onSkip={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByTestId("hire-why")).toHaveTextContent("give it a name and a role");
    fireEvent.change(screen.getByTestId("hire-name"), { target: { value: "Ada" } });
    expect(screen.getByTestId("hire-why")).toHaveTextContent("give it a role");
    fireEvent.change(screen.getByTestId("hire-role"), { target: { value: "Writer" } });
    expect(screen.queryByTestId("hire-why")).toBeNull();
  });
});

// #463: Hire (focusKey bumped) puts focus in the name field; the form opened by HR's plan (focusKey 0) leaves it alone.
describe("Hire form focus", () => {
  const props = { agents: [], takenNames: [], onDone: () => undefined, onSkip: () => undefined, onCancel: () => undefined };
  it("focuses the name when the owner opens it, and again on the next press", () => {
    const { rerender } = render(<><textarea data-testid="elsewhere" /><HireForm {...props} focusKey={1} /></>);
    expect(document.activeElement).toBe(screen.getByTestId("hire-name"));
    screen.getByTestId("elsewhere").focus();
    rerender(<><textarea data-testid="elsewhere" /><HireForm {...props} focusKey={2} /></>);
    expect(document.activeElement).toBe(screen.getByTestId("hire-name"));
  });
  it("doesn't take focus when it opens by itself", () => {
    render(<><textarea data-testid="elsewhere" /><HireForm {...props} /></>);
    screen.getByTestId("elsewhere").focus();
    expect(document.activeElement).toBe(screen.getByTestId("elsewhere"));
    render(<HireForm {...props} focusKey={0} />);
    expect(document.activeElement).toBe(screen.getByTestId("elsewhere"));
  });
});
