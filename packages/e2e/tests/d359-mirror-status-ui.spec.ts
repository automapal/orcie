import { expect, test } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// C3 #359, guest side: a shared room mirrored from another Orcie shows the host's own agents with their live state (dot)
// and the tool label only — in the mirror bar and the header member list; idle shows no words and host agents get no
// local profile button. The server side (frames, TTL, names) has its own tests; here the mirror view is a route mock.
type HostActivity = { agentId: string; name?: string; state: "idle" | "working" | "browsing"; tool?: string };
const HOST_ACTIVITY: HostActivity[] = [
  { agentId: "scout1", name: "Scout", state: "working", tool: "bash" },
  { agentId: "read1", name: "Reader", state: "browsing" },
  { agentId: "rest1", name: "Resting", state: "idle" },
];

for (const width of [1280, 390]) {
  test(`the guest mirror shows the host agents' live state and tool label, never their work (${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await signInAsOwner(page.request);
    const list = (await (await page.request.get("/api/conversations")).json()) as { conversations: { id: string; kind: string }[] };
    const room = list.conversations.find((c) => c.kind === "room");
    test.skip(!room, "this server has no room");
    await page.route("**/api/conversations", async (r) => {
      if (r.request().method() !== "GET") return r.fallback();
      const res = await r.fetch();
      const body = await res.json() as { conversations: { id: string }[] };
      const conversations = body.conversations.map((c) => c.id === room!.id
        ? { ...c, mirror: { hostOrg: "Acme", state: "active", agents: [], hostActivity: HOST_ACTIVITY } } : c);
      await r.fulfill({ response: res, json: { ...body, conversations } });
    });
    await page.goto(`/c/${room!.id}`);
    // The mirror keeps its own compact line and menu (it is not the host's room).
    await expect(page.getByTestId("mirror-line")).toContainText("Acme");
    await expect(page.getByTestId("room-agents")).toHaveCount(0);
    // The mirror header member list carries the host agents, with no local profile button. On a phone the header's
    // member stack is hidden by design (styles.css max-width 480px), so the room-header menu has them there too.
    if (width > 480) {
      await page.getByTestId("member-stack").click();
      const memberRows = page.getByTestId("member-row");
      const scoutMember = memberRows.filter({ hasText: "Scout" });
      await expect(scoutMember).toBeVisible();
      await expect(scoutMember.locator('[data-testid="status-dot"]')).toHaveAttribute("data-status", "working");
      await expect(scoutMember.getByTestId("member-tool")).toHaveText("Bash");
      await expect(scoutMember).toContainText("from Acme");
      await expect(scoutMember.getByTestId("member-profile")).toHaveCount(0);
      const readerMember = memberRows.filter({ hasText: "Reader" });
      await expect(readerMember.locator('[data-testid="status-dot"]')).toHaveAttribute("data-status", "browsing");
      await expect(readerMember.getByTestId("member-tool")).toHaveText("Browsing…");
      const restingMember = memberRows.filter({ hasText: "Resting" });
      await expect(restingMember.locator('[data-testid="status-dot"]')).toHaveAttribute("data-status", "idle");
      await expect(restingMember.getByTestId("member-tool")).toHaveCount(0);
      await page.getByTestId("member-stack").click();
    }
    await page.getByTestId("mirror-menu").click();
    await page.getByTestId("mirror-menu-agents").click();
    const bar = page.getByTestId("mirror-host-activity");
    await expect(bar).toBeVisible();
    await expect(page.getByTestId("mirror-host-title")).toBeVisible();
    await expect(page.getByTestId("mirror-host-title")).toHaveText("Agents from Acme");
    await expect(bar).toHaveAccessibleName("Agents from Acme");
    const rows = bar.getByTestId("mirror-host-agent");
    await expect(rows).toHaveCount(3);
    const scout = rows.filter({ hasText: "Scout" });
    await expect(scout.locator('[data-testid="status-dot"]')).toHaveAttribute("data-status", "working");
    await expect(scout.getByTestId("mirror-host-tool")).toHaveText("Bash");
    const reader = rows.filter({ hasText: "Reader" });
    await expect(reader.locator('[data-testid="status-dot"]')).toHaveAttribute("data-status", "browsing");
    await expect(reader.getByTestId("mirror-host-tool")).toHaveText("Browsing…");
    const resting = rows.filter({ hasText: "Resting" });
    await expect(resting.locator('[data-testid="status-dot"]')).toHaveAttribute("data-status", "idle");
    await expect(resting.getByTestId("mirror-host-tool")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  });
}
