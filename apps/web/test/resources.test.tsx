import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ResourcesDialog, resourcesErrorText } from "../src/ResourcesDialog";
import { AgentMenu } from "../src/AgentMenu";
import { ApiError } from "../src/api";

const host = { cpus: 8, memoryMb: 16384, cpusMin: 1, cpusMax: 8, memoryMinMb: 1024, memoryMaxMb: 12288, presets: [{ label: "Small", cpus: 1, memoryMb: 2048 }, { label: "Medium", cpus: 2, memoryMb: 4096 }] };
const load = async () => ({ host, models: ["sonnet", "opus", "haiku"] });
const cur = { cpus: 1, memoryMb: 2048, model: "sonnet" };

describe("Resources and model (R)", () => {
  it("shows the engine's size, and saves only what changed", async () => {
    const onSave = vi.fn(async () => undefined), onClose = vi.fn();
    render(<ResourcesDialog name="Ada" current={cur} load={load} onSave={onSave} onClose={onClose} />);
    expect(await screen.findByTestId("resources-host")).toHaveTextContent("Docker has 8 CPU and 16 GB. One agent may use up to 12 GB");
    expect(screen.getByTestId("resources-save")).toBeDisabled();
    fireEvent.change(screen.getByTestId("resources-cpus"), { target: { value: "3" } });
    fireEvent.change(screen.getByTestId("resources-model"), { target: { value: "opus" } });
    fireEvent.click(screen.getByTestId("resources-save"));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ cpus: 3, model: "opus" }));
    expect(onClose).toHaveBeenCalled();
  });
  it("a preset sets both CPU and memory", async () => {
    const onSave = vi.fn(async () => undefined);
    render(<ResourcesDialog name="Ada" current={cur} load={load} onSave={onSave} onClose={() => undefined} />);
    fireEvent.click((await screen.findAllByTestId("resources-preset"))[1]!);
    fireEvent.click(screen.getByTestId("resources-save"));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ cpus: 2, memoryMb: 4096 }));
  });
  it("blocks fractions and values outside the range, and words refusals", async () => {
    render(<ResourcesDialog name="Ada" current={cur} load={load} onSave={async () => { throw new ApiError(400, "bad_resources"); }} onClose={() => undefined} />);
    fireEvent.change(await screen.findByTestId("resources-cpus"), { target: { value: "9" } });
    expect(screen.getByTestId("resources-invalid")).toBeInTheDocument();
    fireEvent.change(screen.getByTestId("resources-cpus"), { target: { value: "1.5" } });
    expect(screen.getByTestId("resources-save")).toBeDisabled();
    fireEvent.change(screen.getByTestId("resources-cpus"), { target: { value: "2" } });
    fireEvent.click(screen.getByTestId("resources-save"));
    expect(await screen.findByTestId("resources-error")).toHaveTextContent("isn't allowed here");
    expect(resourcesErrorText(new ApiError(404))).toMatch(/not found/);
    expect(resourcesErrorText(new ApiError(503, "limits_failed"))).toMatch(/refused that size.*Nothing was changed/);
  });
  it("says so when the limits can't be read", async () => {
    render(<ResourcesDialog name="Ada" current={cur} load={async () => ({ host: undefined, models: [] })} onSave={async () => undefined} onClose={() => undefined} />);
    expect(await screen.findByTestId("resources-load-error")).toHaveTextContent("Check that Docker is running");
  });
  it("the Manage menu shows the current size and model, and the server's warning after saving", async () => {
    const onResources = vi.fn(async () => ({ warning: "Web access is on and Ada has under 4 GB, so the browser may run out of memory." }));
    render(<AgentMenu agent={{ id: "ada", name: "Ada", size: cur }} actions={{ onRestart: async () => undefined, onLayoff: async () => ({}), onResources, loadResources: load }} onLaidOff={() => undefined} />);
    fireEvent.click(screen.getByTestId("agent-menu"));
    expect(screen.getByTestId("menu-resources")).toHaveTextContent("Resources and model (1 CPU, 2 GB, sonnet)…");
    fireEvent.click(screen.getByTestId("menu-resources"));
    fireEvent.change(await screen.findByTestId("resources-memory"), { target: { value: "3" } });
    fireEvent.click(screen.getByTestId("resources-save"));
    await waitFor(() => expect(onResources).toHaveBeenCalledWith("ada", { memoryMb: 3072 }));
    expect(await screen.findByTestId("agent-menu-note")).toHaveTextContent("Ada now has 1 CPU, 3 GB and sonnet. Web access is on");
  });
});
