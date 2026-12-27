// [automapal-orcie-fe-3] Lead #317: Approve… opens the picker with focus on the role chosen, also after a Cancel.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AccessRequests } from "../../src/AccessRequests";
import type { Api } from "../../src/api";

const when = (ms: number) => new Date(Date.now() + ms).toISOString();
const row = { id: "p_ann", displayName: "Ann Lee", email: "ann@example.test", requestedAt: when(-3_600_000), expiresAt: when(13 * 86_400_000) };

function mount() {
  const api = { accessRequests: vi.fn(async () => ({ requests: [row], full: false })), approveAccess: vi.fn(async () => ({})) };
  render(<AccessRequests api={api as unknown as Api} rooms={[{ id: "room1", title: "Team" }]} changes={0} onCount={() => undefined} onSignedOut={() => undefined} />);
}

describe("Approve… focus follows the chosen role (lead #317)", () => {
  it("opens on read only the first time", async () => {
    mount();
    fireEvent.click(await screen.findByTestId("access-approve"));
    await waitFor(() => expect(screen.getByTestId("access-role-viewer")).toHaveFocus());
  });
  it("reopens on the role picked before Cancel", async () => {
    mount();
    fireEvent.click(await screen.findByTestId("access-approve"));
    fireEvent.click(screen.getByTestId("access-role-member"));
    expect(screen.getByTestId("access-role-member")).toBeChecked();
    fireEvent.click(screen.getByTestId("access-cancel"));
    await waitFor(() => expect(screen.getByTestId("access-approve")).toHaveFocus());
    fireEvent.click(screen.getByTestId("access-approve"));
    expect(screen.getByTestId("access-role-member")).toBeChecked();
    await waitFor(() => expect(screen.getByTestId("access-role-member")).toHaveFocus());
  });
});
