// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { DoctorSection, DoctorHomeBanner, DOCTOR_TEXT } from "../../src/Doctor";
import { GetStarted, type GetStartedState } from "../../src/GetStarted";
import { ApiError, parseDoctorChecks, type Api, type DoctorCheck } from "../../src/api";

const OK: DoctorCheck = { id: "server", name: "Server", level: "ok", detail: "running on port 8080" };
const FAIL: DoctorCheck = { id: "providers", name: "AI providers", level: "fail", detail: "no provider signed in", fix: "Sign in to Claude, or run `orcie provider signin claude`.", action: "providers" };
const WARN: DoctorCheck = { id: "agents", name: "Agents", level: "warn", detail: "2 agents stopped", fix: "Restart them.", action: "restart-agents", agentIds: ["a1", "a2"] };
const fake = (checks: DoctorCheck[] | undefined | Error, over: Partial<Api> = {}) => ({
  doctor: checks instanceof Error ? vi.fn().mockRejectedValue(checks) : vi.fn().mockResolvedValue(checks), restartAgent: vi.fn().mockResolvedValue(undefined), ...over,
}) as unknown as Api;

describe("parseDoctorChecks", () => {
  it("keeps well-formed checks and drops the rest", () => {
    const out = parseDoctorChecks([OK, { name: "x", level: "bad", detail: "" }, { name: 1 }, null, { ...WARN, action: "nope", agentIds: ["a", 3] }]);
    expect(out.map((c) => c.name)).toEqual(["Server", "Agents"]);
    expect(out[1]).toMatchObject({ id: "agents", action: undefined, agentIds: ["a"] });
    expect(parseDoctorChecks([{ name: "Old", level: "ok", detail: "" }])[0]!.id).toBe("Old");
    expect(parseDoctorChecks("no")).toEqual([]);
  });
});

describe("Doctor in Settings (item 4)", () => {
  it("is hidden while the server doesn't serve /api/doctor", async () => {
    const api = fake(undefined);
    const { container } = render(<DoctorSection api={api} onSignedOut={vi.fn()} />);
    await waitFor(() => expect(api.doctor).toHaveBeenCalled());
    expect(container.querySelector("[data-testid=doctor-section]")).toBeNull();
  });
  it("all passed: says so", async () => {
    render(<DoctorSection api={fake([OK, { ...OK, id: "disk", name: "Disk" }])} onSignedOut={vi.fn()} />);
    expect((await screen.findByTestId("doctor-summary")).textContent).toBe(DOCTOR_TEXT.allOk(2));
    expect(screen.queryByTestId("doctor-problems")).toBeNull();
  });
  it("lists failures before warnings with their fix, code as code", async () => {
    render(<DoctorSection api={fake([OK, WARN, FAIL])} onSignedOut={vi.fn()} />);
    const rows = (await screen.findByTestId("doctor-problems")).querySelectorAll("[data-testid=doctor-check]");
    expect([...rows].map((r) => r.getAttribute("data-level"))).toEqual(["fail", "warn"]);
    const fix = rows[0]!.querySelector("[data-testid=doctor-fix]")!;
    expect(fix.textContent).toBe("Fix: Sign in to Claude, or run orcie provider signin claude.");
    expect(fix.querySelector("code")?.textContent).toBe("orcie provider signin claude");
    expect(screen.getByTestId("doctor-summary").textContent).toBe(DOCTOR_TEXT.okCount(1));
  });
  it("problems and nothing passed: no \"0 other checks\" line", async () => {
    render(<DoctorSection api={fake([FAIL])} onSignedOut={vi.fn()} />);
    await screen.findByTestId("doctor-problems");
    expect(screen.queryByTestId("doctor-summary")).toBeNull();
  });
  it("the providers button opens AI providers", async () => {
    const open = vi.fn();
    render(<DoctorSection api={fake([FAIL])} onSignedOut={vi.fn()} onOpenProviders={open} />);
    const b = await screen.findByTestId("doctor-action");
    expect(b.textContent).toBe("Open AI providers");
    fireEvent.click(b);
    expect(open).toHaveBeenCalledTimes(1);
  });
  it("restart restarts each listed agent, then runs the check again", async () => {
    const api = fake([WARN]);
    render(<DoctorSection api={api} onSignedOut={vi.fn()} />);
    fireEvent.click(await screen.findByTestId("doctor-action"));
    await waitFor(() => expect(api.restartAgent).toHaveBeenCalledTimes(2));
    expect(api.restartAgent).toHaveBeenCalledWith("a1");
    expect(api.restartAgent).toHaveBeenCalledWith("a2");
    expect((await screen.findByTestId("doctor-note")).textContent).toBe(DOCTOR_TEXT.restarted);
    await waitFor(() => expect(api.doctor).toHaveBeenCalledTimes(2));
  });
  it("restart without agent ids offers no button", async () => {
    render(<DoctorSection api={fake([{ ...WARN, agentIds: [] }])} onSignedOut={vi.fn()} />);
    await screen.findByTestId("doctor-problems");
    expect(screen.queryByTestId("doctor-action")).toBeNull();
  });
  it("Run again asks again; a failed run says so", async () => {
    const doctor = vi.fn().mockResolvedValueOnce([OK]).mockRejectedValueOnce(new ApiError(500, "oops"));
    render(<DoctorSection api={fake([], { doctor } as Partial<Api>)} onSignedOut={vi.fn()} />);
    await screen.findByTestId("doctor-summary");
    fireEvent.click(screen.getByTestId("doctor-run"));
    expect((await screen.findByTestId("doctor-error")).textContent).toBe(DOCTOR_TEXT.failed);
    expect(doctor).toHaveBeenCalledTimes(2);
  });
});

describe("Doctor on Home (item 4)", () => {
  it("shows nothing when every check passed", async () => {
    const api = fake([OK]);
    const { container } = render(<DoctorHomeBanner api={api} onSignedOut={vi.fn()} />);
    await waitFor(() => expect(api.doctor).toHaveBeenCalled());
    expect(container.querySelector("[data-testid=doctor-home]")).toBeNull();
  });
  it("shows only the problems, titled by the worst", async () => {
    render(<DoctorHomeBanner api={fake([OK, WARN, FAIL])} onSignedOut={vi.fn()} />);
    expect((await screen.findByTestId("doctor-home-title")).textContent).toBe(DOCTOR_TEXT.homeTitle);
    expect(screen.getAllByTestId("doctor-check").map((r) => r.getAttribute("data-name"))).toEqual(["AI providers", "Agents"]);
  });
  it("warnings only: the softer title", async () => {
    render(<DoctorHomeBanner api={fake([OK, WARN])} onSignedOut={vi.fn()} />);
    expect((await screen.findByTestId("doctor-home-title")).textContent).toBe(DOCTOR_TEXT.homeWarn);
  });
  it("Check again clears the banner once fixed", async () => {
    const doctor = vi.fn().mockResolvedValueOnce([FAIL]).mockResolvedValueOnce([{ ...FAIL, level: "ok" }]);
    const { container } = render(<DoctorHomeBanner api={fake([], { doctor } as Partial<Api>)} onSignedOut={vi.fn()} />);
    fireEvent.click(await screen.findByTestId("doctor-home-run"));
    await waitFor(() => expect(container.querySelector("[data-testid=doctor-home]")).toBeNull());
  });
});

// Board #232 [automapal-orcie-fe-4]: the result of a run the owner asked for is said, and Check again that clears the Home banner
// leaves focus on the page's title, not <body>.
describe("Doctor a11y (board #232)", () => {
  it("Settings: Run again says what it found in a status that was there before", async () => {
    const doctor = vi.fn().mockResolvedValueOnce([OK]).mockResolvedValueOnce([OK, WARN]).mockResolvedValueOnce([FAIL]).mockResolvedValueOnce([OK, OK]);
    render(<DoctorSection api={fake([], { doctor } as Partial<Api>)} onSignedOut={vi.fn()} />);
    await screen.findByTestId("doctor-summary");
    const say = screen.getByTestId("doctor-announce");
    expect(say).toHaveAttribute("role", "status");
    expect(say.textContent).toBe(""); // the first load says nothing
    fireEvent.click(screen.getByTestId("doctor-run"));
    await waitFor(() => expect(say.textContent).toBe(`${DOCTOR_TEXT.homeWarn} ${DOCTOR_TEXT.okCount(1)} `));
    fireEvent.click(screen.getByTestId("doctor-run"));
    await waitFor(() => expect(say.textContent).toBe(`${DOCTOR_TEXT.homeTitle} `));
    fireEvent.click(screen.getByTestId("doctor-run"));
    await waitFor(() => expect(say.textContent).toBe(`${DOCTOR_TEXT.allOk(2)} `));
    expect(screen.getByTestId("doctor-announce")).toBe(say);
  });
  it("Settings: a busy Run again does nothing and stays a focusable button", async () => {
    let done: (v: DoctorCheck[]) => void = () => {};
    const doctor = vi.fn().mockResolvedValueOnce([OK]).mockImplementationOnce(() => new Promise((r) => { done = r; }));
    render(<DoctorSection api={fake([], { doctor } as Partial<Api>)} onSignedOut={vi.fn()} />);
    const b = await screen.findByTestId("doctor-run");
    await waitFor(() => expect(b).toHaveAttribute("aria-disabled", "false"));
    fireEvent.click(b);
    await waitFor(() => expect(b).toHaveAttribute("aria-disabled", "true"));
    expect(b).not.toBeDisabled();
    fireEvent.click(b);
    expect(doctor).toHaveBeenCalledTimes(2);
    done([OK]);
    await waitFor(() => expect(screen.getByTestId("doctor-announce").textContent).toBe(`${DOCTOR_TEXT.allOk(1)} `));
  });
  // The real Get started page (the banner finds its title through the page it sits in), not a hand-made section.
  const fresh: GetStartedState = { twoFactorEnrolled: false, workers: 0, hasHr: true, roomsWithAgents: 0, roomsWithMessages: 0 };
  const actions = { onSetUpTwoFactor: () => undefined, onHire: () => undefined, onNewRoom: () => undefined };
  it("Home: Check again that clears the banner puts focus on the title and says all passed", async () => {
    const doctor = vi.fn().mockResolvedValueOnce([FAIL]).mockResolvedValueOnce([{ ...FAIL, level: "ok" }, OK]);
    render(<GetStarted state={fresh} actions={actions} health={<DoctorHomeBanner api={fake([], { doctor } as Partial<Api>)} onSignedOut={vi.fn()} />} />);
    const status = screen.getByTestId("doctor-home-cleared");
    expect(status).toHaveAttribute("role", "status");
    const b = await screen.findByTestId("doctor-home-run");
    b.focus();
    fireEvent.click(b);
    await waitFor(() => expect(screen.queryByTestId("doctor-home")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("gs-title")));
    expect(screen.getByTestId("doctor-home-cleared")).toBe(status);
    expect(status.textContent).toBe(DOCTOR_TEXT.allOk(2));
  });
  it("Home: Check again that still finds problems keeps focus on the button", async () => {
    const doctor = vi.fn().mockResolvedValueOnce([FAIL]).mockResolvedValueOnce([FAIL, WARN]);
    render(<GetStarted state={fresh} actions={actions} health={<DoctorHomeBanner api={fake([], { doctor } as Partial<Api>)} onSignedOut={vi.fn()} />} />);
    const b = await screen.findByTestId("doctor-home-run");
    b.focus();
    fireEvent.click(b);
    await waitFor(() => expect(screen.getAllByTestId("doctor-check")).toHaveLength(2));
    expect(document.activeElement).toBe(screen.getByTestId("doctor-home-run"));
    expect(screen.getByTestId("doctor-home-cleared").textContent).toBe("");
  });
});
