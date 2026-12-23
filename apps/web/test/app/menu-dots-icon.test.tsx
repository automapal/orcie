// zh-CN sweep (lead #29): the "more" buttons drew a text "⋯". Under lang="zh-CN" the CJK font draws it as one solid bar,
// so on a phone the room menu, the shared-room controls and the DM header's Manage looked like a minus. They now draw the
// same SVG icon in every language, and keep their names for screen readers. Author: automapal-orcie-fe-3.
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentMenu } from "../../src/AgentMenu";
import { MirrorControls } from "../../src/MirrorBar";
import { RoomControls } from "../../src/RoomControls";
import { setLocale } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

const drawsIcon = (el: HTMLElement) => {
  expect(el.textContent).not.toContain("⋯");
  expect(el.querySelector("svg.ic")).not.toBeNull();
  expect(el.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
};

describe("the more buttons draw an icon, not a text ⋯", () => {
  for (const loc of ["en", "zh-CN"] as const) {
    it(`room menu, shared-room controls and Manage (${loc})`, () => {
      act(() => setLocale(loc));
      render(<RoomControls title="design" memberIds={[]} agents={[]} onAdd={vi.fn()} onRemove={vi.fn()} onUpdate={vi.fn()} />);
      const room = screen.getByTestId("room-menu");
      drawsIcon(room);
      expect(room).toHaveAccessibleName();

      render(<MirrorControls mirror={{ hostOrg: "Acme", hostActivity: [], state: "active", agents: [{ agentId: "a1", name: "Scout" }] }} myAgents={[{ id: "a1", name: "Scout", status: "idle" }]}
        onAdd={vi.fn()} onRemove={vi.fn()} onLeave={vi.fn()} />);
      const more = screen.getByTestId("mirror-menu");
      drawsIcon(more);
      expect(more).toHaveAccessibleName();

      render(<AgentMenu agent={{ id: "w1", name: "Writer" }} actions={{ onRestart: vi.fn(async () => undefined), onLayoff: vi.fn(async () => ({})) }} onLaidOff={() => undefined} />);
      drawsIcon(screen.getByTestId("agent-menu").querySelector(".manage-dots") as HTMLElement);
    });
  }
});
