import { expect, test, type Page } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #229 card actions: Check connection and Disconnect on a connected service agent's card in Settings > Safety.
// GET /api/agents gets two connected agents added, and the probe and DELETE routes for them are stubbed from the server's contract
// (POST /api/connectors/:id/probe answers { probe, agent }, DELETE /api/connectors/:id answers { agent }), since the e2e server has
// no live service to reach. Flow: Check (ok, then login expired), Disconnect → Cancel (focus back, nothing sent) → Disconnect.
// At 1280 and 390, light and dark, English and 简体中文; ORCIE_SHOTS=<dir> writes the screenshots there.
// [automapal-orcie-frontend]

const extra = [
  { id: "conn-acme", name: "Acme", connector: { service: "Acme Cloud", status: "connected" } },
  { id: "conn-research", name: "研究助手", connector: { service: "Example Agents", status: "connected" } },
];

async function stub(page: Page) {
  let base: Record<string, unknown> = {};
  await page.route((u) => u.pathname === "/api/agents", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const res = await route.fetch();
    const body = (await res.json()) as { agents: Record<string, unknown>[] };
    base = body.agents.find((a) => a["id"] === "echo") ?? body.agents[0]!;
    body.agents = [...body.agents, ...extra.map((x) => ({ ...base, ...x, dmId: undefined }))];
    return route.fulfill({ response: res, json: body });
  });
  const agent = (id: string, status: string) => {
    const x = extra.find((e) => e.id === id)!;
    return { ...base, ...x, dmId: undefined, connector: { ...x.connector, status } };
  };
  const probes: string[] = [];
  const deletes: string[] = [];
  await page.route((u) => /^\/api\/connectors\/[^/]+\/probe$/.test(u.pathname), async (route) => {
    const id = new URL(route.request().url()).pathname.split("/")[3]!;
    probes.push(id);
    // Acme's first check is fine; its second finds the login expired.
    const expired = id === "conn-acme" && probes.filter((p) => p === id).length > 1;
    return route.fulfill({ json: { probe: expired ? "login_expired" : "ok", agent: agent(id, expired ? "login expired" : "connected") } });
  });
  await page.route((u) => /^\/api\/connectors\/[^/]+$/.test(u.pathname), async (route) => {
    if (route.request().method() !== "DELETE") return route.continue();
    const id = new URL(route.request().url()).pathname.split("/")[3]!;
    deletes.push(id);
    return route.fulfill({ json: { agent: agent(id, "connected") } });
  });
  return { probes, deletes };
}

/** Visible elements past the right edge, small tap targets, and text that runs out of its box, inside `root`. */
async function audit(page: Page, root: string) {
  return page.evaluate((sel) => {
    const vw = document.documentElement.clientWidth;
    const out: string[] = [];
    const r = document.querySelector(sel);
    if (!r) return ["missing " + sel];
    for (const el of Array.from(r.querySelectorAll<HTMLElement>("*"))) {
      const b = el.getBoundingClientRect();
      if (b.width === 0 || b.height === 0 || getComputedStyle(el).visibility === "hidden") continue;
      const id = `${el.tagName.toLowerCase()}${el.dataset["testid"] ? "[" + el.dataset["testid"] + "]" : ""}.${el.className}`.slice(0, 80);
      if (b.right > vw + 0.5) out.push(`overflow ${id} right=${Math.round(b.right)}`);
      if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX === "visible" && el.clientWidth > 0) out.push(`spills ${id}`);
      if (el.matches("button, input:not([type=hidden])") && b.height < 40) out.push(`small ${id} ${Math.round(b.width)}x${Math.round(b.height)}`);
    }
    if (document.documentElement.scrollWidth > vw) out.push(`page scrolls sideways ${document.documentElement.scrollWidth}`);
    return out;
  }, root);
}

for (const locale of ["en", "zh-CN"] as const) {
  for (const scheme of ["light", "dark"] as const) {
    for (const [width, height] of [[1280, 800], [390, 844]] as const) {
      const zh = locale === "zh-CN";
      test(`connected agent card actions at ${locale} ${scheme} ${width}`, async ({ page }, info) => {
        await signInAsOwner(page.request);
        await page.setViewportSize({ width, height });
        await page.emulateMedia({ colorScheme: scheme });
        if (zh) await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
        const sent = await stub(page);
        await page.goto("/settings/safety");
        const section = page.getByTestId("connected-agents-section");
        const cards = section.getByTestId("connector-card");
        await expect(cards).toHaveCount(2);
        const acme = cards.filter({ hasText: "Acme" });
        const research = cards.filter({ hasText: "研究助手" });
        await acme.scrollIntoViewIfNeeded();

        // Check connection, fine: a status note names the agent.
        await acme.getByTestId("connector-check").click();
        const note = acme.getByTestId("connector-card-note");
        await expect(note).toHaveText(zh ? /Acme/ : "Acme can reach its service.");
        await expect(note).toHaveAttribute("role", "status");

        // Check again, login expired: the chip changes, the note is an alert and the sign-in appears.
        await acme.getByTestId("connector-check").click();
        await expect(acme.getByTestId("connector-status")).toHaveText(zh ? "登录已过期" : "login expired");
        await expect(note).toHaveAttribute("role", "alert");
        await expect(acme.getByTestId("connector-signin")).toBeVisible();
        expect(sent.probes).toEqual(["conn-acme", "conn-acme"]);

        // The other card: Check (ok) then open Disconnect; the confirm takes focus on Cancel.
        await research.getByTestId("connector-check").click();
        await expect(research.getByTestId("connector-card-note")).toHaveAttribute("role", "status");
        await research.getByTestId("connector-remove").click();
        const confirm = research.getByTestId("connector-remove-confirm");
        await expect(confirm).toBeVisible();
        await expect(confirm).toContainText("Example Agents");
        await expect(research.getByTestId("connector-remove-no")).toBeFocused();
        await expect(research.getByTestId("connector-card-note")).toHaveCount(0);

        const list = section.getByTestId("connector-list");
        await list.scrollIntoViewIfNeeded();
        // The screenshot: Acme with its check note and sign-in, 研究助手 with the confirm open.
        expect(await audit(page, "[data-testid=connected-agents-section]")).toEqual([]);
        await list.screenshot({ path: info.outputPath(`actions-${locale}-${scheme}-${width}.png`) });
        if (process.env.ORCIE_SHOTS) await list.screenshot({ path: `${process.env.ORCIE_SHOTS}/actions-${locale}-${scheme}-${width}.png` });
        // #94: Cancel and the real Disconnect run once, in English, light, at 1280; the other variants stop at the screenshot. [automapal-orcie-frontend]
        if (zh || scheme !== "light" || width !== 1280) return;

        // Cancel: the confirm goes, focus is back on Disconnect, and nothing was deleted.
        await research.getByTestId("connector-remove-no").click();
        await expect(confirm).toHaveCount(0);
        await expect(research.getByTestId("connector-remove")).toBeFocused();
        expect(sent.deletes).toEqual([]);

        // Disconnect for real: the card goes and the section note says so.
        await research.getByTestId("connector-remove").click();
        await research.getByTestId("connector-remove-yes").click();
        await expect(cards).toHaveCount(1);
        await expect(section.getByTestId("connect-note")).toContainText("Example Agents");
        expect(sent.deletes).toEqual(["conn-research"]);
      });
    }
  }
}
