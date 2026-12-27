// #232 [automapal-orcie-fe-2]: the header's model line reads the version each Claude alias resolves to from the contract
// (CLAUDE_MODEL_VERSION, next to AGENT_MODELS), so bumping an alias there is the only change the web needs.
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ChatHeader } from "../../src/ChatHeader";
import { AGENT_MODELS, CLAUDE_MODEL_VERSION, type ConversationView } from "../../src/contract";
import en from "../../src/i18n/en.json";
import zh from "../../src/i18n/zh-CN.json";

const dm = { id: "d", kind: "dm", title: "Ada" } as unknown as ConversationView;
const modelLine = (model: string) => {
  const { unmount } = render(<ChatHeader conversation={dm} agent={{ name: "Ada", status: "idle", model }} working={false} onEditProfile={() => undefined} />);
  const text = screen.getByTestId("agent-model").textContent;
  unmount();
  return text;
};

describe("#232 Claude model version in the chat header", () => {
  it("every Claude alias has a version in the contract", () => {
    expect(Object.keys(CLAUDE_MODEL_VERSION).sort()).toEqual([...AGENT_MODELS].sort());
  });

  it("an alias shows its contract version; a full id drops claude-; other models show as they are", () => {
    for (const m of AGENT_MODELS) expect(modelLine(m)).toBe(CLAUDE_MODEL_VERSION[m]);
    expect(modelLine("opus")).toBe("opus-5-6"); // #375 [automapal-orcie-be-3]: CLI 2.1.358 runs Opus 5.6 and Sonnet 5.6
    expect(modelLine("sonnet")).toBe("sonnet-5-6");
    expect(modelLine("haiku")).toBe("haiku-5-5");
    expect(modelLine("claude-opus-5-5")).toBe("opus-5-5"); // a pinned full id shows what it pins
    expect(modelLine("claude-sonnet-5-5")).toBe("sonnet-5-5");
    expect(modelLine("gpt-5.5")).toBe("gpt-5.5");
  });

  // #375 [automapal-orcie-be-3]: the ResourcesDialog picker labels (model.<alias>) name the same release as the header, in both languages.
  it("the model picker labels name the contract version", () => {
    for (const m of AGENT_MODELS) {
      const [family, major, minor] = CLAUDE_MODEL_VERSION[m].split("-");
      const name = `${family[0].toUpperCase()}${family.slice(1)} ${major}.${minor}`;
      for (const dict of [en, zh] as unknown as Record<string, unknown>[]) expect(dict[`model.${m}`]).toMatch(new RegExp(`^${name}[:：]`));
    }
  });
});
