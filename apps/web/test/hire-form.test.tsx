import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { HireForm, hirePrompt } from "../src/HireForm";

describe("hire wizard", () => {
  it("writes one line per field, skipping empty ones and squashing whitespace", () => {
    expect(hirePrompt({ name: " Ada ", role: "Backend engineer", purpose: "Fix\\n  builds", team: "", managerName: "Bo", size: "large", web: false, notes: "" }))
      .toBe("Please hire an agent named Ada.\nRole: Backend engineer\nWhat it is for: Fix\\n builds\nReports to: Bo\nSize: Large · 4 CPUs, 8 GB\nWeb access: no");
    expect(hirePrompt({ name: "A", role: "r", purpose: "line one\nline two", team: "", managerName: "", size: "standard", web: true, notes: "" })).toContain("What it is for: line one line two");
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
    expect(onDone).toHaveBeenCalledWith("Please hire an agent named Cy.\nRole: Designer\nReports to: Bo\nSize: Standard · 2 CPUs, 4 GB\nWeb access: no");
  });
});

describe("Hire form explains a disabled submit", () => {
  it("names what is missing, and points to Just talk to HR", async () => {
    const { HireForm } = await import("../src/HireForm");
    render(<HireForm agents={[]} takenNames={[]} loadProviders={async () => []} onDone={vi.fn()} onSkip={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByTestId("hire-why")).toHaveTextContent("give it a name and a role");
    fireEvent.change(screen.getByTestId("hire-name"), { target: { value: "Ada" } });
    expect(screen.getByTestId("hire-why")).toHaveTextContent("give it a role");
    fireEvent.change(screen.getByTestId("hire-role"), { target: { value: "Writer" } });
    expect(screen.queryByTestId("hire-why")).toBeNull();
  });
});
