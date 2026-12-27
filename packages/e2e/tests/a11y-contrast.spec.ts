import { expect, test, type Page } from "@playwright/test";
import { CSRF, ECHO_DM, signInAsOwner } from "./helpers";

// a11y sweep [automapal-orcie-fe-3]: every word on these screens reads at least 4.5:1 against what is behind it (3:1 for large
// text), in light and dark. It caught the red of Cancel, Lay off… and "New" (4.1), "Archive this room" (3.3), the green "All
// checks passed" (3.5) and the Quick switch's selected row (2.1) in dark, and the Web tag (3.8) in light.
// Text over a picture or gradient (avatars) and symbol-only text (✓, ▾) are left out: their colour isn't the whole story.
const lowContrast = (page: Page) => page.evaluate(() => {
  const rgba = (c: string): number[] => { const srgb = c.startsWith("color(srgb"); const m = c.replace("color(srgb", "").match(/[\d.]+/g)!.map(Number); const k = srgb ? 255 : 1; return [m[0]! * k, m[1]! * k, m[2]! * k, m[3] ?? 1]; };
  const lum = ([r, g, b]: number[]) => { const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r!) + 0.7152 * f(g!) + 0.0722 * f(b!); };
  const over = (top: number[], under: number[]) => [0, 1, 2].map((i) => top[i]! * top[3]! + under[i]! * (1 - top[3]!)).concat(1);
  const out: string[] = [];
  for (const el of Array.from(document.querySelectorAll("body *"))) {
    const r = el.getBoundingClientRect(), s = getComputedStyle(el);
    if (!r.width || !r.height || s.visibility === "hidden" || s.display === "none") continue;
    const text = Array.from(el.childNodes).filter((n) => n.nodeType === 3).map((n) => n.textContent ?? "").join("").trim();
    if (!/[\p{L}\p{N}]/u.test(text) || el.closest(":disabled, [aria-disabled=true]")) continue;
    const layers: number[][] = []; let picture = false;
    for (let e: Element | null = el; e; e = e.parentElement) {
      const es = getComputedStyle(e); if (es.backgroundImage !== "none") { picture = true; break; }
      const c = rgba(es.backgroundColor); if (c[3]! > 0) { layers.push(c); if (c[3] === 1) break; }
    }
    if (picture) continue;
    let bg = [255, 255, 255, 1]; for (const l of layers.reverse()) bg = over(l, bg);
    const fg = over(rgba(s.color), bg);
    const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x); const ratio = (a! + 0.05) / (b! + 0.05);
    const px = parseFloat(s.fontSize), large = px >= 24 || (px >= 18.66 && Number(s.fontWeight) >= 700);
    if (ratio < (large ? 3 : 4.5)) out.push(`${ratio.toFixed(2)} ${el.tagName.toLowerCase()}[${el.getAttribute("data-testid") ?? el.className}] "${text.slice(0, 30)}" ${s.color}`);
  }
  return out;
});

let roomId = "", hrDm = "";
test.beforeAll(async ({ request }) => {
  const s = await signInAsOwner(request);
  const H = { [CSRF]: s.csrfToken };
  const agents = ((await (await request.get("/api/agents")).json()) as { agents: { role?: string; dmId: string }[] }).agents;
  hrDm = agents.find((a) => a.role === "hr")!.dmId;
  const convs = ((await (await request.get("/api/conversations")).json()) as { conversations: { id: string; kind: string; title?: string }[] }).conversations;
  roomId = convs.find((c) => c.title === "a11y contrast room")?.id ?? "";
  if (!roomId) {
    const r = await request.post("/api/rooms", { data: { title: "a11y contrast room", agentIds: ["echo"] }, headers: H });
    roomId = ((await r.json()) as { id: string }).id;
    await request.post(`/api/conversations/${roomId}/messages`, { data: { text: "hello room", clientMessageId: "a11y-contrast-1" }, headers: H });
    await request.post("/api/tasks", { data: { agentId: "echo", title: "a11y contrast task", text: "check" }, headers: H });
  }
  // #345 [automapal-orcie-fe-2]: a message with inline code, so the room view below checks it (the dark code text was 4.39:1).
  await request.post(`/api/conversations/${roomId}/messages`, { data: { text: "run `npm run ci` first", clientMessageId: "a11y-contrast-code" }, headers: H });
});

const VIEWS: { name: string; path: () => string; open?: (p: Page) => Promise<void> }[] = [
  { name: "home", path: () => "/" },
  { name: "room", path: () => `/c/${roomId}` },
  { name: "room menu", path: () => `/c/${roomId}`, open: async (p) => { await p.getByTestId("room-menu").click(); } },
  { name: "HR's chat", path: () => `/c/${hrDm}` },
  { name: "agent menu", path: () => `/c/${ECHO_DM}`, open: async (p) => { await p.getByTestId("agent-menu").click(); } },
  { name: "limits", path: () => `/c/${ECHO_DM}`, open: async (p) => { await p.getByTestId("agent-menu").click(); await p.getByTestId("menu-limits").click(); } },
  { name: "tasks", path: () => "/tasks" },
  { name: "Settings → System", path: () => "/settings/system" },
  { name: "quick switch", path: () => "/", open: async (p) => { await p.keyboard.press("Control+k"); await p.keyboard.type("a"); } },
];
for (const scheme of ["light", "dark"] as const) for (const v of VIEWS) {
  test(`text contrast: ${v.name}, ${scheme}`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto(v.path());
    await expect(page.locator("#root > *").first()).toBeVisible();
    await page.waitForTimeout(800);
    if (v.open) { await v.open(page); await page.waitForTimeout(400); }
    expect(await lowContrast(page)).toEqual([]);
  });
}
