// #385: the state of each provider's image build, for POST/GET /api/providers/:id/setup and the owner-only `provider-setup` event.
// The build itself is injected (main.ts runs docker); this keeps the state machine and is tested without Docker.
// Author: [automapal-orcie-be]
import { PROVIDER_SETUP_EVENT, PROVIDER_SETUP_STEPS, type ProviderSetupErrorCode, type ProviderSetupView } from "@orcie/contract";

export type SetupOutcome = { readonly ok: true } | { readonly ok: false; readonly error: ProviderSetupErrorCode };
/** Runs one provider's setup; calls `step(i)` as each of PROVIDER_SETUP_STEPS begins (0-based). Must not throw with build output. */
export type SetupRunner = (id: string, step: (i: number) => void) => Promise<SetupOutcome>;

export interface ProviderSetup {
  view(id: string): ProviderSetupView;
  /** Starts a build unless one is running; returns the current view either way. */
  start(id: string): ProviderSetupView;
}

const STEPS = [...PROVIDER_SETUP_STEPS];
const percentOf = (step: number) => Math.round((step / STEPS.length) * 100);

export function createProviderSetup(o: { run: SetupRunner; publish: (v: ProviderSetupView) => void }): ProviderSetup {
  const states = new Map<string, ProviderSetupView>();
  const set = (v: ProviderSetupView) => { states.set(v.id, v); o.publish(v); return v; };
  const view = (id: string): ProviderSetupView => states.get(id) ?? { id, state: "idle", steps: STEPS, step: 0, percent: 0 };
  return {
    view,
    start(id) {
      const cur = view(id);
      if (cur.state === "building") return cur;
      const first = set({ id, state: "building", steps: STEPS, step: 0, percent: 0 });
      void (async () => {
        let out: SetupOutcome;
        try { out = await o.run(id, (i) => { if (states.get(id)?.state === "building") set({ id, state: "building", steps: STEPS, step: i, percent: percentOf(i) }); }); }
        catch { out = { ok: false, error: "build_failed" }; }
        const at = states.get(id)?.step ?? 0;
        set(out.ok ? { id, state: "ready", steps: STEPS, step: STEPS.length - 1, percent: 100 } : { id, state: "failed", steps: STEPS, step: at, percent: percentOf(at), error: out.error });
      })();
      return first;
    },
  };
}
