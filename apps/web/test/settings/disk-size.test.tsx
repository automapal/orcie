// The per-agent disk limit in Resources (GAPS, commander's 1314592): the disk's use, the 10/20/40 GB choice sent on its own,
// the slow shrink, and the server's refusals in plain words.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ResourcesDialog, resourcesErrorText } from "../../src/ResourcesDialog";
import { Api, ApiError } from "../../src/api";
import { formatResources, resourcesOf } from "../../src/agentInfo";

const host = { cpus: 8, memoryMb: 16384, cpusMin: 1, cpusMax: 8, memoryMinMb: 1024, memoryMaxMb: 12288, presets: [] };
const load = async () => ({ host, models: ["sonnet"] });
const cur = { cpus: 1, memoryMb: 2048, model: "sonnet", diskGb: 20, diskUsedGb: 12.4, browserDiskGb: 2 };

describe("disk size", () => {
  it("shows what's in use, offers only sizes the files fit in, and sends the disk on its own", async () => {
    const onSave = vi.fn(async () => undefined), onClose = vi.fn();
    render(<ResourcesDialog name="Ada" current={cur} load={load} onSave={onSave} onClose={onClose} />);
    expect(screen.getByTestId("resources-disk-used")).toHaveTextContent("12.4 of 20 GB used");
    expect(screen.getByRole("meter", { name: "Disk in use" })).toHaveAttribute("aria-valuenow", "12.4");
    expect(screen.getByTestId("resources-browser-disk")).toHaveTextContent("Its browser keeps its own 2 GB disk.");
    expect(screen.getByTestId("resources-disk-10")).toBeDisabled(); // 12.4 GB + 1 GB headroom doesn't fit in 10
    expect(screen.getByTestId("resources-disk-20")).toHaveAttribute("aria-checked", "true");
    expect(screen.getByTestId("resources-disk-save")).toBeDisabled();
    fireEvent.change(await screen.findByTestId("resources-cpus"), { target: { value: "2" } }); // a CPU edit isn't sent with the disk
    fireEvent.click(screen.getByTestId("resources-disk-40"));
    expect(screen.queryByTestId("resources-disk-shrink")).toBeNull();
    fireEvent.click(screen.getByTestId("resources-disk-save"));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ diskGb: 40 }));
    expect(onClose).toHaveBeenCalled();
  });

  it("warns that a smaller disk restarts the agent, waits for it, and words a refusal", async () => {
    let fail!: (e: unknown) => void;
    const onSave = vi.fn(() => new Promise<void>((_, rej) => { fail = rej; }));
    render(<ResourcesDialog name="Ada" current={{ ...cur, diskGb: 40, diskUsedGb: 3 }} load={load} onSave={onSave} onClose={() => undefined} />);
    fireEvent.click(screen.getByTestId("resources-disk-10"));
    expect(screen.getByTestId("resources-disk-shrink")).toHaveTextContent("restarts Ada's container, which takes 10 to 30 seconds");
    fireEvent.click(screen.getByTestId("resources-disk-save"));
    // #255 [automapal-orcie-frontend]: the sr-only resources-status line says it too, so look at the button itself.
    await waitFor(() => expect(screen.getByTestId("resources-disk-save")).toHaveTextContent("Resizing the disk… up to 30 seconds"));
    expect(screen.getByTestId("resources-status")).toHaveTextContent("Resizing the disk… up to 30 seconds");
    expect(screen.getByTestId("resources-cancel")).toBeDisabled();
    fail(new ApiError(409, "disk_shrink_needs_stop"));
    expect(await screen.findByTestId("resources-disk-error")).toHaveTextContent("working right now");
    expect(screen.getByTestId("resources-disk-save")).not.toBeDisabled();
  });

  it("no disk section without a disk limit; plain words for every disk refusal", () => {
    render(<ResourcesDialog name="Ada" current={{ cpus: 1, memoryMb: 2048, model: "sonnet" }} load={load} onSave={async () => undefined} onClose={() => undefined} />);
    expect(screen.queryByTestId("resources-disk")).toBeNull();
    expect(resourcesErrorText(new ApiError(400, "disk_too_small"))).toMatch(/don't fit.*Nothing was changed/);
    expect(resourcesErrorText(new ApiError(503, "disk_resize_failed"))).toMatch(/keeps its old size/);
    expect(resourcesErrorText(new ApiError(409, "disk_resize_running"))).toMatch(/already running/);
    expect(resourcesErrorText(new ApiError(409, "no_disk"))).toMatch(/Disk limits are off/);
  });

  it("reads and words the server's sizes, ignoring odd values", () => {
    const r = resourcesOf({ resources: { cpus: 1, memoryMb: 2048, diskGb: 20, diskUsedGb: 3.25, browserDiskGb: 2 } });
    expect(formatResources(r!)).toBe("1 CPU, 2 GB memory, 3.3 of 20 GB disk used");
    expect(formatResources(resourcesOf({ resources: { cpus: 1, memoryMb: 2048, diskGb: 20 } })!)).toBe("1 CPU, 2 GB memory, 20 GB disk");
    expect(resourcesOf({ resources: { cpus: 1, memoryMb: 2048, diskGb: -1, diskUsedGb: 3 } as never })).toEqual({ cpus: 1, memoryMb: 2048 });
  });

  it("the client sends only a size the server offers, and never with another field", async () => {
    const api = new Api({ fetch: vi.fn() as never });
    await expect(api.setResources("a_x", { diskGb: 15 })).rejects.toThrow("invalid disk size");
    await expect(api.setResources("a_x", { diskGb: 20, cpus: 2 })).rejects.toThrow("on its own");
  });
});
