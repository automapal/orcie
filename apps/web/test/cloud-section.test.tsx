// C0 on the page: Settings → Automapal cloud. Hidden unless this build offers it; Connect gives an approve link (https only),
// the page follows until connected, says so when the approval lapses, and turns server refusals into words.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CloudSection } from "../src/CloudSection";
import { ApiError, safeHttpsUrl, type CloudStatus } from "../src/api";

const APPROVE = "https://orcie.automapal.com/approve/r1";
function fake(states: CloudStatus[], register: () => Promise<string> = async () => APPROVE) {
  let i = 0;
  return { cloudStatus: vi.fn(async () => states[Math.min(i++, states.length - 1)]!), cloudRegister: vi.fn(register) };
}

describe("Settings: Automapal cloud", () => {
  it("shows nothing when this Orcie doesn't offer the cloud", async () => {
    const api = fake([{ offered: false, registered: false, signInReady: false }]);
    const { container } = render(<CloudSection api={api} onSignedOut={() => undefined} pollMs={0} />);
    await waitFor(() => expect(api.cloudStatus).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });

  it("Connect shows the approve link, then the page follows until connected", async () => {
    const api = fake([
      { offered: true, registered: false, signInReady: false },
      { offered: true, registered: false, signInReady: false, approveUrl: APPROVE },
      { offered: true, registered: true, signInReady: true, instanceId: "inst_1" },
    ]);
    render(<CloudSection api={api} onSignedOut={() => undefined} pollMs={10} />);
    fireEvent.click(await screen.findByTestId("cloud-connect"));
    const link = await screen.findByTestId("cloud-approve");
    expect(link).toHaveAttribute("href", APPROVE);
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(await screen.findByTestId("cloud-connected")).toHaveTextContent("Connected as inst_1. You can sign in with Google from anywhere");
  });

  it("says so when the approval lapses without a connection", async () => {
    const api = fake([
      { offered: true, registered: false, signInReady: false },
      { offered: true, registered: false, signInReady: false },
    ]);
    render(<CloudSection api={api} onSignedOut={() => undefined} pollMs={10} />);
    fireEvent.click(await screen.findByTestId("cloud-connect"));
    expect(await screen.findByTestId("cloud-expired")).toBeInTheDocument();
    expect(screen.getByTestId("cloud-connect")).toBeEnabled();
  });

  it("turns refusals into words, and offers two-step set-up when that's what's missing", async () => {
    const need = vi.fn();
    const api = fake([{ offered: true, registered: false, signInReady: false }], async () => { throw new ApiError(403, "2fa_required"); });
    render(<CloudSection api={api} onSignedOut={() => undefined} onNeedTwoFactor={need} pollMs={0} />);
    fireEvent.click(await screen.findByTestId("cloud-connect"));
    expect(await screen.findByTestId("cloud-error")).toHaveTextContent("Turn on two-step sign-in first");
    fireEvent.click(screen.getByTestId("cloud-2fa"));
    expect(need).toHaveBeenCalled();
  });

  it("an approve address is a link only when it is plain https", () => {
    expect(safeHttpsUrl(APPROVE)).toBe(APPROVE);
    for (const bad of ["javascript:alert(1)", "http://orcie.automapal.com/a", "data:text/html,x", "https://u:p@evil.example/", "//evil.example", 5, undefined]) expect(safeHttpsUrl(bad)).toBeUndefined();
  });
});
