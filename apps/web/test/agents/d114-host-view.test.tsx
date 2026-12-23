// D114 in the list and the chat: a host agent is tagged "Mac", greyed out while host agents are off, and a crashed session
// offers Restart (POST /api/agents/:id/restart).
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { HostAgentBar, hostTag } from "../../src/HostAgent";
import { ApiError } from "../../src/api";

const noop = () => undefined;

describe("D114: host agents shown", () => {
  it("the tag: Mac, Mac · off, Mac · stopped (warn)", () => {
    expect(hostTag({ folder: "/srv/a", state: "running" })).toEqual({ text: "Mac", title: "Runs on this Mac, as you, in /srv/a.", warn: false });
    expect(hostTag({ folder: "/srv/a", state: "crashed", off: true }).text).toBe("Mac · off");
    expect(hostTag({ folder: "/srv/a", state: "crashed" })).toMatchObject({ text: "Mac · stopped", warn: true });
  });
  it("running: the folder only", () => {
    render(<HostAgentBar host={{ folder: "/srv/a", state: "running" }} onRestart={vi.fn()} onSignedOut={noop} />);
    expect(screen.getByTestId("host-agent-folder")).toHaveTextContent("in /srv/a");
    expect(screen.queryByTestId("host-agent-restart")).toBeNull();
  });
  it("off: says so, and no Restart even if crashed", () => {
    render(<HostAgentBar host={{ folder: "/srv/a", state: "crashed", off: true }} onRestart={vi.fn()} onSignedOut={noop} />);
    expect(screen.getByTestId("host-agent-off")).toHaveTextContent("Settings → Safety");
    expect(screen.queryByTestId("host-agent-restart")).toBeNull();
  });
  it("crashed: Restart calls it, and a refusal reads plainly", async () => {
    const onRestart = vi.fn(async () => { throw new ApiError(409, "host_agents_off"); });
    render(<HostAgentBar host={{ folder: "/srv/a", state: "crashed" }} onRestart={onRestart} onSignedOut={noop} />);
    expect(screen.getByTestId("host-agent-crashed")).toHaveTextContent("stopped twice");
    fireEvent.click(screen.getByTestId("host-agent-restart"));
    await waitFor(() => expect(onRestart).toHaveBeenCalled());
    expect(await screen.findByTestId("host-agent-error")).toHaveTextContent("Host agents are off");
  });
});

describe("D114 slice 2: kind host", () => {
  it("normalizeAgent keeps kind host, and anything unknown is a container", async () => {
    const { normalizeAgent } = await import("../../src/api");
    const base = { id: "a", name: "A", status: "idle", dmId: "dm-a", model: "sonnet", role: "worker" } as never;
    expect(normalizeAgent({ ...(base as object), kind: "host" } as never).kind).toBe("host");
    expect(normalizeAgent({ ...(base as object), kind: "weird" } as never).kind).toBe("container");
    expect(normalizeAgent({ ...(base as object), kind: "external" } as never).kind).toBe("external");
  });
  it("lay-off of a host agent: no archive box, and its folder stays", async () => {
    const { LayoffDialog } = await import("../../src/AgentMenu");
    const onLayoff = vi.fn(async () => ({ archive: undefined }));
    render(<LayoffDialog agent={{ id: "h1", name: "Site", kind: "host" }} onLayoff={onLayoff} onClose={noop} onDone={noop} />);
    expect(screen.getByTestId("layoff-host")).toHaveTextContent("its folder is left as it is");
    expect(screen.queryByTestId("layoff-archive")).toBeNull();
    fireEvent.change(screen.getByTestId("layoff-confirm"), { target: { value: "Site" } });
    fireEvent.click(screen.getByTestId("layoff-submit"));
    await waitFor(() => expect(onLayoff).toHaveBeenCalledWith("h1", "Site", false));
  });
});

describe("D114: a host agent's Profile", () => {
  it("has no web access or browser to switch", async () => {
    const { EditProfileForm } = await import("../../src/EditProfileForm");
    render(<EditProfileForm name="Site" profile={{ role: "Dev", description: "", instructions: "" }} hostAgent onSave={vi.fn()} onCancel={noop} />);
    expect(screen.getByTestId("profile-host-tools")).toHaveTextContent("no web access or browser");
    expect(screen.queryByTestId("profile-web")).toBeNull();
    expect(screen.queryByTestId("profile-browser")).toBeNull();
  });
});
