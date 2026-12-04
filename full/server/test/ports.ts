import { createServer } from "node:net";
const isFree = (port: number) => new Promise<boolean>((res) => { const s = createServer(); s.once("error", () => res(false)); s.listen(port, "127.0.0.1", () => s.close(() => res(true))); });
export const ALL = [0, 10, 20, 40, 50, 60, 70, 100, 200, 300, 400, 500, 600].flatMap((o) => [o, o + 1000, o + 2000]);
export async function freeBase(offsets: number[] = ALL): Promise<number> {
  for (let i = 0; i < 300; i++) { const base = 12000 + Math.floor(Math.random() * 18000); if ((await Promise.all(offsets.map((o) => isFree(base + o)))).every(Boolean)) return base; } 
  throw new Error("no free port block found");
}

export async function waitUp(url: string, ms = 30000): Promise<void> {
  const end = Date.now() + ms; let last = "no attempt";
  while (Date.now() < end) { try { await fetch(url); return; } catch (e) { last = String((e as Error).message); await new Promise((r) => setTimeout(r, 200)); } }
  throw new Error(`server did not start: ${url} gave no answer for ${ms} ms (${last})`);
}
