// [automapal-orcie-fe-3] Q179 audit of #177: the Resources and model dialog must keep the model picker, and saving a
// model must still work, when the container limits can't be read. One test per criterion; a gap would be an it.fails.
// App.loadResources catches the limits read (api.resourceHost) on its own and resolves with `host: undefined`, so the
// dialog is exercised here with that answer, directly and through the Manage menu.
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ResourcesDialog, type SizeChange } from "../../src/ResourcesDialog";
import { AgentMenu } from "../../src/AgentMenu";
import { DISK_SIZES_GB } from "../../src/contract";

const cur = { cpus: 2, memoryMb: 4096, model: "deepseek-chat" };
const providers = [
  { id: "deepseek", name: "DeepSeek", signedIn: true, models: ["deepseek-chat", "deepseek-reasoner"], defaultModel: "deepseek-chat" },
  { id: "claude", name: "Claude", signedIn: true, models: ["sonnet", "opus"], defaultModel: "sonnet" },
];
// The answer App.loadResources gives when GET /api/resources fails: no host, everything else intact.
const noLimits = async () => ({ host: undefined, models: ["deepseek-chat", "deepseek-reasoner"], providerName: "DeepSeek", providerId: "deepseek", providers });

describe("#177 audit: Resources and model without the container limits", () => {
  it("1. the model picker is shown, with the agent's models, and the current one chosen", async () => {
    render(<ResourcesDialog name="HR" current={cur} load={noLimits} onSave={async () => undefined} onClose={() => undefined} />);
    const pick = await screen.findByTestId("resources-model") as HTMLSelectElement;
    expect([...pick.options].map((o) => o.value)).toEqual(expect.arrayContaining(["deepseek-chat", "deepseek-reasoner"]));
    expect(pick.value).toBe("deepseek-chat");
    expect(pick).toBeEnabled();
  });

  it("2. the failure is announced as an alert that says the model can still be changed; CPU and memory are hidden", async () => {
    render(<ResourcesDialog name="HR" current={cur} load={noLimits} onSave={async () => undefined} onClose={() => undefined} />);
    const alert = await screen.findByTestId("resources-load-error");
    expect(alert).toHaveAttribute("role", "alert");
    expect(alert).toHaveTextContent("The CPU and memory limits could not be read");
    expect(alert).toHaveTextContent("The model can still be changed here.");
    expect(screen.queryByTestId("resources-cpus")).toBeNull();
    expect(screen.queryByTestId("resources-memory")).toBeNull();
    expect(screen.queryByTestId("resources-reading")).toBeNull();
  });

  it("3. saving a new model sends only the model (no CPU or memory) and closes", async () => {
    const onSave = vi.fn(async () => undefined), onClose = vi.fn();
    render(<ResourcesDialog name="HR" current={cur} load={noLimits} onSave={onSave} onClose={onClose} />);
    const save = await screen.findByTestId("resources-save");
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByTestId("resources-model"), { target: { value: "deepseek-reasoner" } });
    expect(save).toBeEnabled();
    fireEvent.click(save);
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ model: "deepseek-reasoner" }));
    expect(onClose).toHaveBeenCalled();
  });

  it("4. the issue's example: DeepSeek to Claude can be picked and saved without the limits", async () => {
    const onSave = vi.fn(async (_c: SizeChange) => undefined);
    render(<ResourcesDialog name="HR" current={cur} load={noLimits} onSave={onSave} onClose={() => undefined} />);
    fireEvent.change(await screen.findByTestId("resources-provider-pick"), { target: { value: "claude" } });
    fireEvent.click(screen.getByTestId("resources-save"));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ providerId: "claude", model: "sonnet" })));
    expect(onSave.mock.calls[0]![0]).not.toHaveProperty("cpus");
    expect(onSave.mock.calls[0]![0]).not.toHaveProperty("memoryMb");
  });

  it("5. the disk section still shows and saves alongside the model picker", async () => {
    const onSave = vi.fn(async () => undefined);
    const other = DISK_SIZES_GB.find((gb) => gb > 10)!;
    render(<ResourcesDialog name="HR" current={{ ...cur, diskGb: 10 }} load={noLimits} onSave={onSave} onClose={() => undefined} />);
    await screen.findByTestId("resources-model");
    const disk = screen.getByTestId("resources-disk");
    fireEvent.click(within(disk).getByTestId(`resources-disk-${other}`));
    fireEvent.click(screen.getByTestId("resources-disk-save"));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ diskGb: other }));
  });

  it("6. through the Manage menu, a model saved without the limits reaches onResources as just the model", async () => {
    const onResources = vi.fn(async () => ({}));
    render(<AgentMenu agent={{ id: "hr", name: "HR", providerId: "deepseek", size: cur }} actions={{ onRestart: async () => undefined, onLayoff: async () => ({}), onResources, loadResources: noLimits }} onLaidOff={() => undefined} />);
    fireEvent.click(screen.getByTestId("agent-menu"));
    fireEvent.click(screen.getByTestId("menu-resources"));
    fireEvent.change(await screen.findByTestId("resources-model"), { target: { value: "deepseek-reasoner" } });
    fireEvent.click(screen.getByTestId("resources-save"));
    await waitFor(() => expect(onResources).toHaveBeenCalledWith("hr", { model: "deepseek-reasoner" }));
  });
});
