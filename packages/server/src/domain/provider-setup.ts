import { PROVIDER_SETUP_ERROR_CODES, PROVIDER_SETUP_STEPS, type ProviderSetupErrorCode, type ProviderSetupStatus } from "@orcie/contract";

/** What a builder reports while it works: the 0-based step it is in, and how far through that step (0..1). */
export type SetupReport = (step: number, fraction?: number) => void;
/** Builds one provider's image. Reports as it goes; rejects with an Error whose message is plain words. */
export type ProviderImageBuilder = (providerId: string, report: SetupReport) => Promise<void>;

export interface ProviderSetupDeps {
  /** Providers this install can build an image for (the ones it lists as not set up). */
  readonly buildable: () => readonly string[];
  /** Providers that already run (their image exists). */
  readonly ready: (id: string) => boolean;
  readonly build: ProviderImageBuilder;
  readonly publish: (providerId: string, status: ProviderSetupStatus) => void;
  readonly audit: (kind: "provider.setup_started" | "provider.setup_done" | "provider.setup_failed", providerId: string, detail: string) => void;
}
export interface ProviderSetup {
  /** undefined: unknown provider (404). */
  status(id: string): ProviderSetupStatus | undefined;
  /** Starts a build (or a retry). A build already running is left alone. undefined: unknown provider. */
  start(id: string): ProviderSetupStatus | undefined;
  /** Resolves when the build of this provider has ended (tests). */
  settled(id: string): Promise<void>;
}

const STEPS = PROVIDER_SETUP_STEPS;
const idle = (): ProviderSetupStatus => ({ state: "idle", steps: STEPS, step: 0, percent: 0 });
const READY: ProviderSetupStatus = { state: "ready", steps: STEPS, step: STEPS.length - 1, percent: 100 };
const FALLBACK = "The build did not finish. Try again; if it keeps failing, check the computer's internet connection and free disk space.";

/** A builder failure with a code the page can word itself. Any other error counts as "unknown". */
export class SetupError extends Error {
  constructor(message: string, readonly code: ProviderSetupErrorCode) { super(message); this.name = "SetupError"; }
}
export const errorCodeOf = (e: unknown): ProviderSetupErrorCode =>
  e instanceof SetupError && PROVIDER_SETUP_ERROR_CODES.includes(e.code) ? e.code : "unknown";

/** A failure the owner can read: one short line, no stack, no paths from a trace. */
export function plainError(e: unknown): string {
  const raw = e instanceof Error ? e.message : typeof e === "string" ? e : "";
  const line = raw.split("\n").map((l) => l.trim()).find((l) => l.length > 0 && !/^\s*at\s/.test(l) && !/^[A-Za-z]*Error:?\s*$/.test(l)) ?? "";
  const clean = line.replace(/^(?:[A-Za-z]*Error):\s*/, "").slice(0, 200);
  return clean.length > 0 ? clean : FALLBACK;
}

export function createProviderSetup(d: ProviderSetupDeps): ProviderSetup {
  const state = new Map<string, ProviderSetupStatus>();
  const running = new Map<string, Promise<void>>();
  const known = (id: string) => d.buildable().includes(id) || d.ready(id);
  const set = (id: string, s: ProviderSetupStatus) => { state.set(id, s); d.publish(id, s); };
  const current = (id: string): ProviderSetupStatus => state.get(id) ?? (d.ready(id) ? READY : idle());
  return {
    status: (id) => (known(id) ? current(id) : undefined),
    start(id) {
      if (!known(id)) return undefined;
      const now = current(id);
      if (now.state === "building" || now.state === "ready") return now;
      set(id, { state: "building", steps: STEPS, step: 0, percent: 0 });
      d.audit("provider.setup_started", id, "");
      const report: SetupReport = (step, fraction = 0) => {
        const prev = state.get(id);
        if (!prev || prev.state !== "building") return;
        const s = Math.max(prev.step, Math.min(STEPS.length - 1, Math.floor(step)));
        const f = Math.max(0, Math.min(1, fraction));
        // Only ever forward: a step never goes back and the percent never drops.
        const percent = Math.max(prev.percent, Math.min(99, Math.floor(((s + f) / STEPS.length) * 100)));
        if (s === prev.step && percent === prev.percent) return;
        set(id, { state: "building", steps: STEPS, step: s, percent });
      };
      const p = (async () => {
        try {
          await d.build(id, report);
          set(id, READY);
          d.audit("provider.setup_done", id, "");
        } catch (e) {
          const prev = state.get(id);
          const error = plainError(e);
          set(id, { state: "failed", steps: STEPS, step: prev?.step ?? 0, percent: prev?.percent ?? 0, error, errorCode: errorCodeOf(e) });
          d.audit("provider.setup_failed", id, error);
        } finally { running.delete(id); }
      })();
      running.set(id, p);
      return current(id);
    },
    settled: (id) => running.get(id) ?? Promise.resolve(),
  };
}
