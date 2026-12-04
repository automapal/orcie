// One check for the pause state, used for GET /api/pause, POST /api/pause and /api/resume, and the `pause` stream event
// (QA on 0ee6c9b): `paused` must be true to count, and `since` is kept only when it is a real time.
import type { PauseState } from "./contract";

export function normalizePauseEvent(v: unknown): PauseState {
  const r = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const since = r["since"];
  return r["paused"] === true
    ? { paused: true, ...(typeof since === "string" && !Number.isNaN(Date.parse(since)) ? { since } : {}) }
    : { paused: false };
}
