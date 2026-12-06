// C0 on the page: Settings → Automapal cloud. Hidden unless this build offers it; Connect gives an approve link (https only),
// the page follows until connected, says so when the approval lapses, and turns server refusals into words.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CloudSection } from "../src/CloudSection";
import { ApiError, safeHttpsUrl, type CloudStatus } from "../src/api";

const APPROVE = "https://orcie.automapal.com/approve/r1";
function fake(states: CloudStatus[], register: (name?: string) => Promise<string> = async () => APPROVE, claim: (name: string) => Promise<string | undefined> = async () => NAME_APPROVE) {
  let i = 0;
  return { cloudStatus: vi.fn(async () => states[Math.min(i++, states.length - 1)]!), cloudRegister: vi.fn(register), cloudClaimName: vi.fn(claim) };
}
const NAME_APPROVE = "https://orcie.automapal.com/approve/n1";
/** C1: Connect is off until a name is typed that passes the early check. */
async function typeName(name = "ann", id = "cloud-connect-name") { fireEvent.change(await screen.findByTestId(id), { target: { value: name } }); }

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
    await typeName();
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
    await typeName();
    fireEvent.click(await screen.findByTestId("cloud-connect"));
    expect(await screen.findByTestId("cloud-expired")).toBeInTheDocument();
    expect(screen.getByTestId("cloud-connect")).toBeEnabled();
  });

  it("turns refusals into words, and offers two-step set-up when that's what's missing", async () => {
    const need = vi.fn();
    const api = fake([{ offered: true, registered: false, signInReady: false }], async () => { throw new ApiError(403, "2fa_required"); });
    render(<CloudSection api={api} onSignedOut={() => undefined} onNeedTwoFactor={need} pollMs={0} />);
    await typeName();
    fireEvent.click(await screen.findByTestId("cloud-connect"));
    expect(await screen.findByTestId("cloud-error")).toHaveTextContent("Turn on two-step sign-in first");
    fireEvent.click(screen.getByTestId("cloud-2fa"));
    expect(need).toHaveBeenCalled();
  });

  it("Connect asks for the name first: off until it looks right, the early check in words, the address previewed, and the name sent along", async () => {
    const api = fake([{ offered: true, registered: false, signInReady: false }]);
    render(<CloudSection api={api} onSignedOut={() => undefined} pollMs={0} />);
    expect(await screen.findByTestId("cloud-connect")).toBeDisabled();
    await typeName("A b");
    expect((screen.getByTestId("cloud-connect-name") as HTMLInputElement).value).toBe("a b");
    expect(screen.getByTestId("cloud-connect-name-hint")).toHaveTextContent("Use 3 to 32 characters");
    expect(screen.getByTestId("cloud-connect")).toBeDisabled();
    await typeName("admin");
    expect(screen.getByTestId("cloud-connect-name-hint")).toHaveTextContent("That name is reserved");
    await typeName("Ann-Lab");
    expect(screen.getByTestId("cloud-connect-name-hint")).toHaveTextContent("Your address will be https://ann-lab.orcie.automapal.com");
    fireEvent.click(screen.getByTestId("cloud-connect"));
    await waitFor(() => expect(api.cloudRegister).toHaveBeenCalledWith("ann-lab"));
    expect(await screen.findByTestId("cloud-waiting")).toHaveTextContent("The name ann-lab is claimed right after");
  });

  it("connected without a name: pick one, claim it, approve it at the cloud, then the address with Copy and the tunnel state", async () => {
    const base = { offered: true, registered: true, signInReady: true, instanceId: "inst_1" } as const;
    const api = fake([
      { ...base, nameState: "none", tunnel: "off" },
      { ...base, nameState: "pending", pendingName: "ann", nameApproveUrl: NAME_APPROVE, tunnel: "off" },
      { ...base, nameState: "active", name: "ann", address: "https://ann.orcie.automapal.com", tunnel: "connecting" },
      { ...base, nameState: "active", name: "ann", address: "https://ann.orcie.automapal.com", tunnel: "on" },
    ]);
    const write = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText: write }, configurable: true });
    render(<CloudSection api={api} onSignedOut={() => undefined} pollMs={10} />);
    await typeName("ann", "cloud-name");
    fireEvent.click(screen.getByTestId("cloud-name-claim"));
    await waitFor(() => expect(api.cloudClaimName).toHaveBeenCalledWith("ann"));
    expect(await screen.findByTestId("cloud-name-approve")).toHaveAttribute("href", NAME_APPROVE);
    const link = await screen.findByTestId("cloud-address");
    expect(link).toHaveAttribute("href", "https://ann.orcie.automapal.com");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    await waitFor(() => expect(screen.getByTestId("cloud-tunnel")).toHaveTextContent("Reachable at this address from anywhere."));
    fireEvent.click(screen.getByTestId("cloud-address-copy"));
    await waitFor(() => expect(write).toHaveBeenCalledWith("https://ann.orcie.automapal.com"));
    expect(await screen.findByText("Copied")).toBeInTheDocument();
  });

  it("a refused name says why in words and the owner picks another right there, never redoing Connect", async () => {
    const base = { offered: true, registered: true, signInReady: true } as const;
    const api = fake([{ ...base, nameState: "refused", nameError: "name_taken" }], undefined, async () => { throw new ApiError(409, "name_held"); });
    render(<CloudSection api={api} onSignedOut={() => undefined} pollMs={0} />);
    expect(await screen.findByTestId("cloud-name-refused")).toHaveTextContent("That name is taken. Pick another.");
    expect(screen.queryByTestId("cloud-connect")).toBeNull();
    await typeName("bob", "cloud-name");
    fireEvent.click(screen.getByTestId("cloud-name-claim"));
    expect(await screen.findByTestId("cloud-error")).toHaveTextContent("held for its owner for 30 days");
    expect(api.cloudRegister).not.toHaveBeenCalled();
  });

  it("the address is a link only when it is exactly the name under the cloud's domain", async () => {
    const { Api } = await import("../src/api");
    const answer = (o: Record<string, unknown>) => {
      const a = new Api();
      (a as unknown as { call: () => Promise<unknown> }).call = async () => ({ offered: true, registered: true, ...o });
      return a.cloudStatus();
    };
    expect((await answer({ nameState: "active", name: "ann", address: "https://ann.orcie.automapal.com" })).address).toBe("https://ann.orcie.automapal.com");
    expect((await answer({ nameState: "active", name: "ann", address: "https://evil.example" })).address).toBeUndefined();
    expect((await answer({ nameState: "active", name: "<b>x</b>", address: "https://x" })).name).toBeUndefined();
    expect((await answer({ nameState: "weird", nameApproveUrl: "javascript:alert(1)" })).nameApproveUrl).toBeUndefined();
  });

  it("an approve address is a link only when it is plain https", () => {
    expect(safeHttpsUrl(APPROVE)).toBe(APPROVE);
    for (const bad of ["javascript:alert(1)", "http://orcie.automapal.com/a", "data:text/html,x", "https://u:p@evil.example/", "//evil.example", 5, undefined]) expect(safeHttpsUrl(bad)).toBeUndefined();
  });
});
