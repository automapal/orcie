Author: automapal-frontend-dev

- 2026-12-09, `automapal-frontend-dev`: D100 provider switch in the web UI.
  - `apps/web/src/ResourcesDialog.tsx`: an "AI provider" picker when the server lists two or more providers. Picking another one resets the model to that provider's default, holds CPU, memory and disk, says what happens (current work finishes first, then the container restarts on the new provider; memory, notes, files, rooms and history stay) and sends exactly `{providerId, model}`. A signed-out provider can't be picked. The PUT answers 202 at once (backend-dev, Dec 9 contract): the dialog closes with a note, `AgentView.providerSwitch` (checked by `providerSwitchOf`) shows "Switching to X… finishing current work / restarting" in the header and locks Resources, and every `agent` event about a switch refetches the agents. The `provider_fixed` text is gone, and there's text for `provider_not_signed_in`, `switch_running`, `switch_failed` and `provider_via_resources`.
  - `apps/web/src/api.ts` `setResources`: a switch is the provider and model only; anything else alongside is refused before sending.
  - `apps/web/src/HireForm.tsx`: the hire note says the AI can change later.
  - Tests: `apps/web/test/p0-providers.test.tsx`.
  - Written from the contract header in `packages/contract/src/providers.ts` (backend-dev, `349e628a`). No legacy code.
