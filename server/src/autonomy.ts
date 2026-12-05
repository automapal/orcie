export const AUTONOMY_LEVELS = ["off", "supervised", "autonomous"] as const;
export type Autonomy = (typeof AUTONOMY_LEVELS)[number];
export const toAutonomy = (v: unknown): Autonomy => (typeof v === "string" && (AUTONOMY_LEVELS as readonly string[]).includes(v) ? (v as Autonomy) : "off");
export function parseAutonomyBody(b: unknown): Autonomy | null {
  if (!b || typeof b !== "object" || Array.isArray(b)) return null;
  const k = Object.keys(b); if (k.length !== 1 || k[0] !== "autonomy") return null;
  const v = (b as Record<string, unknown>).autonomy; return typeof v === "string" && (AUTONOMY_LEVELS as readonly string[]).includes(v) ? (v as Autonomy) : null;
}
