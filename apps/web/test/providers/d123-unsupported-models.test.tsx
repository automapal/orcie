// D123: OpenAI lists every model the account offers; ones Orcie can't drive yet are shown greyed and never picked.
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { HireForm } from "../../src/HireForm";
import { ResourcesDialog, resourcesErrorText } from "../../src/ResourcesDialog";
import { Api, ApiError, type ProviderModels } from "../../src/api";

const opts = (id: string) => [...(screen.getByTestId(id) as HTMLSelectElement).options].map((o) => ({ v: o.value, t: o.textContent, off: o.disabled }));
const host = { cpus: 8, memoryMb: 16384, cpusMin: 1, cpusMax: 4, memoryMinMb: 1024, memoryMaxMb: 8192, presets: [] };

describe("D123 unsupported models", () => {
  it("the web keeps an unsupported model out of the pickable list, and only if the account lists it", async () => {
    const api = new Api();
    vi.spyOn(api as unknown as { call: () => Promise<unknown> }, "call").mockResolvedValue({
      providers: [{ id: "openai", name: "OpenAI", signedIn: true, models: ["gpt-5.1", "gpt-x-audio", "gpt-5.2"], unsupported: ["gpt-x-audio", "not-listed", "bad name"], defaultModel: "gpt-x-audio" }],
    });
    const [p] = await api.modelsByProvider();
    expect(p!.models).toEqual(["gpt-5.1", "gpt-5.2"]);
    expect(p!.unsupported).toEqual(["gpt-x-audio"]);
    expect(p!.defaultModel).toBe("gpt-5.1");
  });

  it("without the field nothing changes", async () => {
    const api = new Api();
    vi.spyOn(api as unknown as { call: () => Promise<unknown> }, "call").mockResolvedValue({ providers: [{ id: "openai", name: "OpenAI", signedIn: true, models: ["gpt-5.1"], defaultModel: "gpt-5.1" }] });
    const [p] = await api.modelsByProvider();
    expect(p).not.toHaveProperty("unsupported");
  });

  it("Hire lists it greyed as not supported yet, and it can't be chosen", async () => {
    const openai: ProviderModels = { id: "openai", name: "OpenAI", signedIn: true, models: ["gpt-5.1"], defaultModel: "gpt-5.1", unsupported: ["gpt-x-audio"] };
    render(<HireForm agents={[]} takenNames={[]} loadProviders={async () => [openai]} onDone={vi.fn()} onSkip={() => undefined} onCancel={() => undefined} />);
    await screen.findByTestId("hire-model");
    expect(opts("hire-model")).toEqual([{ v: "gpt-5.1", t: "gpt-5.1 (recommended)", off: false }, { v: "gpt-x-audio", t: "gpt-x-audio (not supported yet)", off: true }]);
    fireEvent.change(screen.getByTestId("hire-model"), { target: { value: "gpt-x-audio" } });
    expect((screen.getByTestId("hire-model") as HTMLSelectElement).value).toBe("gpt-5.1");
    expect(screen.getByTestId("hire-ai-openai")).toHaveTextContent("1 model");
  });

  it("Resources: an agent already on an unsupported model sees it as now and not supported yet, and Save stays off", async () => {
    render(<ResourcesDialog name="Ada" current={{ cpus: 2, memoryMb: 4096, model: "gpt-x-audio" }}
      load={async () => ({ host, models: ["gpt-5.1"], unsupported: ["gpt-x-audio", "gpt-y-image"], providerName: "OpenAI" })} onSave={async () => undefined} onClose={() => undefined} />);
    await screen.findByTestId("resources-model");
    expect(opts("resources-model")).toEqual([
      { v: "gpt-x-audio", t: "gpt-x-audio (now) (not supported yet)", off: true },
      { v: "gpt-5.1", t: "gpt-5.1", off: false },
      { v: "gpt-y-image", t: "gpt-y-image (not supported yet)", off: true },
    ]);
    expect(screen.getByTestId("resources-save")).toBeDisabled();
    fireEvent.change(screen.getByTestId("resources-model"), { target: { value: "gpt-5.1" } });
    expect(screen.getByTestId("resources-save")).toBeEnabled();
  });

  it("explains the server's model_not_supported refusal", () => {
    expect(resourcesErrorText(new ApiError(400, "model_not_supported"))).toBe("Orcie can't run that model yet. Pick another one. Nothing was changed.");
  });
});
