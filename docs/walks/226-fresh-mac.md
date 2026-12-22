# #226 Fresh-macOS-user acceptance walk

Author: [automapal-orcie-fe-4].

What the owner asked for in #226: a brand-new macOS user account with only Homebrew runs one install command, then one
`orcie setup`, and ends signed in with a first agent answering. No other terminal question is asked. This walk is for
automapal-commander to run on a clean macOS user, at 1280×800 and 390×844, and for the screenshots to go with the release.

Current behaviour this walk checks (D79 as amended by #234): on a Homebrew cask install `orcie setup` asks **nothing** — it
starts Orcie's engine if needed, builds the images, starts Orcie on `127.0.0.1:8088` and prints a one-time sign-in link.
Signing in to an AI provider happens on the page, not in the terminal. `setup` does not open the browser for you.

## Before you start

- **Machine:** a new macOS user account with only Homebrew installed (no clone, no npm install, no Orcie data folder, no
  Docker Desktop or OrbStack; `orcie setup` will create its own Colima profile `orcie`). macOS 13 or later, Apple silicon or
  Intel.
- **Accounts:** access to the Orcie tap/release, and one AI account you can sign in with: Claude, ChatGPT or Gemini. Use
  whichever you have; step 5 lists the page path for each.
- **Recording:** never paste the one-time sign-in link's `token=…`, a provider token, a provider user code, an API key or a
  2FA code into a message, issue, file or screenshot. Mask them in any terminal capture or screenshot. Record each step as
  `226 step N pass|fail|skip: <what actually appeared>` with the Orcie version/build, who ran it and the date. On a failure
  also capture the screen and run `orcie status`, `orcie doctor` and `orcie logs -n 60`.
- **Captures:** save terminal text/screenshots and browser screenshots as `226-s<step>-<what>-<1280|390>.png` (for example
  `226-s04-home-1280.png`). Include both widths on every page step. Attach them to #226 and the release record.
- **Helper script:** `scripts/walk-226-macos.sh` runs this walk with you [automapal-orcie-fe-2]. Copy it to the new user
  (it needs only macOS's bash and Homebrew) and run `bash walk-226-macos.sh`. It checks steps 1–3 itself, prompts you
  through steps 4–8, takes the screenshots with these names, masks every capture and writes the `226 step N` lines to
  `226-results.txt` (default `~/Desktop/orcie-226-<date>/`). It posts nothing; step 9 stays with you. `--terminal-only`
  stops after step 3. Its own tests: `tools/test-walk-226.sh`.

## Numbered walk

### 1. Confirm the user is clean and Homebrew is there

```sh
sw_vers
uname -m
brew --version
command -v orcie || echo "no orcie yet"
ls "$HOME/Library/Application Support/automapal-orcie" 2>&1 || true
```

- **Expected screen (Terminal):** macOS 13 or later, an architecture (`arm64` or `x86_64`), Homebrew's version, `no orcie
  yet`, and a "No such file or directory" for the Orcie data folder. No Orcie window or data yet.
- **Test ids:** none (Terminal).
- **Capture:** all five outputs; note the macOS version and architecture.
- **Pass when:** the account has Homebrew and no Orcie command, data folder, or running Orcie.

### 2. Install with Homebrew

```sh
brew install --cask automapal/tap/orcie
```

- **Expected screen (Terminal):** Homebrew fetches the tap/release, installs the cask and, by itself, any of
  `node`, `colima`, `docker` and `docker-buildx` that are missing. It ends with `orcie was successfully installed!` (or
  Homebrew's equivalent success line for cask `orcie`). There is **no** `sudo`/admin-password prompt and **no** second
  install command. If Homebrew asks you to sign in to GitHub or fails to find the tap, that is a failure: capture it.
- **Test ids:** none (Terminal).
- **Capture:** the full install transcript (mask nothing except any login token), then:
  ```sh
  command -v orcie
  brew list --cask --versions orcie
  brew list --versions node colima docker docker-buildx
  ```
  Save the paths, versions and install time; confirm the Orcie data folder still does not exist.
- **Pass when:** `orcie` is on `PATH` (Homebrew's bin folder: `/opt/homebrew/bin/orcie` on Apple silicon and
  `/usr/local/bin/orcie` on Intel), the cask and its dependencies are installed, and no data folder was made yet.

### 3. Run `orcie setup`

```sh
orcie setup
```

- **Expected screen (Terminal):** no question is asked. On a clean user with port 8088 free, setup prints, in plain words:
  - `Setup: this checks your machine, builds the agent image and starts Orcie.`
  - `Nothing is installed with sudo and nothing is deleted.`
  - every prerequisite line marked `ok` (no `MISSING` line);
  - when it makes its own Colima VM: `Orcie uses <n> CPUs, <n> GB memory and <n> GB disk; change it any time in Settings → Docker VM.`, then `Starting Orcie's engine…` and `Orcie's engine is running (<time>).`;
  - `Building (this can take a few minutes the first time)...`, then image build output;
  - `Orcie is running: http://127.0.0.1:8088`;
  - `Docker VM: <n> CPUs, <n> GB memory, <n> GB disk (change it in Settings → Docker VM).` (only when setup made a new VM);
  - `Sign in with this one-time link (works once, within 10 minutes, on this machine only):` followed by
    `http://127.0.0.1:8088/api/local-signin?token=…` (mask the `token=…` in captures);
  - `Later: \`orcie status\`, ...` and the last line `Next: sign in to an AI provider on the page (Settings → AI providers).`
- **No** `sudo`/admin password, **no** Y/n or choice question, **no** "daemon", "container runtime" or "context" in
  Orcie's own setup lines. Note how long engine start and the image build took.
- **Test ids:** none (Terminal).
- **Capture:** the terminal transcript/screenshot with the sign-in token masked; the time taken; then run:
  ```sh
  orcie status
  docker context ls
  docker ps
  ```
  `orcie status` should say `Data: <your home folder>/Library/Application Support/automapal-orcie/default`, `Stack:
  running`, `Address: http://127.0.0.1:8088`, `Mode: real agents in containers`, a `Release:` line with the same version as
  the cask and a `Providers: none signed in` line. `docker context ls` shows `colima-orcie` active and `docker ps` answers.
- **Pass when:** setup ends with the running address and one-time link, asks nothing, uses no `sudo`, and `orcie status`
  says running with no provider signed in.

### 4. First sign-in (the printed one-time link)

Open the printed link in a browser on the same Mac, within 10 minutes and once. (If it is lost or used, run `orcie signin`
in Terminal for a fresh link.)

- **Expected screen (Web, `/`):** the browser is redirected to `http://127.0.0.1:8088/` and is signed in. The sidebar shows
  Orcie with the version, the pages Home, Needs you, Settings and a two-factor setup row, a **Hire** button, a **Rooms**
  section with `General`, an **Agents** section with `HR` (the only agent; a real install does not seed the echo test agent),
  and the account button at the bottom. The main area is Home's **Get started** checklist: heading `Welcome to Orcie`,
  progress `0 of 7 steps done. Your agents run on this computer and keep their own memory.`, and steps in order: Connect an
  AI provider, Hire your first agent, Send your agent a first message, Get your agent's answer, Protect your account with
  two-factor, Create a room and add agents, Send your first message in a room.
- **Test ids:** `conversation-list`, `top-version` (matches the cask version); `open-home`, `open-needs`, `open-settings`,
  `twofa-setup`, `hire-top`; conversation row `conversation-item` for `General` and `HR`; `sidebar-footer`; `get-started`,
  `get-started h1` = `Welcome to Orcie`, `gs-progress`, `gs-step` with `data-step="provider|hire|hello|answer|twofa|room|message"`
  and `data-done="false"`, and the first action button `gs-provider` labelled `Choose a provider`. Until a provider is
  signed in, a top notice `claude-banner` (`claude-banner-phone` at 390, with its `-signin` button) says `Claude isn't
  signed in, so your agents can't answer.`; that notice is expected here and clears after step 5. There is no
  `signed-out` screen.
- **At 390:** Home is the sidebar itself; `open-home` is hidden and a `gs-phone` row reads `Get started (0/7)`. Tap
  `gs-phone` to show the `get-started` checklist and use `back` to return.
- **Capture:** `226-s04-home-1280.png` and `226-s04-home-390.png` (390 after opening `gs-phone`); include `top-version` and
  `gs-progress` in the shot.
- **Pass when:** the link lands signed in on `get-started`, the version matches the cask, and nothing says signed out or
  failed. If it shows the `signed-out` screen, capture it and run `orcie signin`.

### 5. Connect an AI provider

In the `get-started` checklist click `gs-provider` (`Choose a provider`). This opens Settings to AI providers.

- **Expected screen (Web, Settings → AI providers):** `settings-page` with the heading/section `AI providers` and
  `providers-section`. Rows `provider-claude`, `provider-openai`, `provider-gemini` (and the other provider rows this build
  lists) start with a not-signed-in state (`provider-state-<id>` says `Not signed in`). Choose the account you have; the
  page paths and test ids are:
  - **Claude:** click `claude-signin-open` (`Sign in to Claude`); the `claude-signin-card` shows `claude-step-server`,
    `claude-step-elsewhere`, the copyable commands `claude-server-cmd` (`sudo orcie provider signin claude`),
    `claude-install-cmd` (`npm install -g @anthropic-ai/claude-code`) and `claude-setup-token-cmd` (`claude setup-token`).
    Follow one: on a computer where Claude Code is available run `claude setup-token`, sign in, then paste the token
    (starts `sk-ant-oat`) into `claude-token` and click `claude-token-save`. (On this Mac the card's server command is for
    a server install; the paste-token path works from any computer with Claude Code.) Expected: `providers-note` says
    `Signed in to Claude.` and `provider-state-claude` says `Signed in`. Errors appear in `claude-signin-error`; never
    capture the token.
  - **ChatGPT:** in `provider-openai`, click `provider-signin-openai` (`Sign in with ChatGPT`). (If the row first says
    `Not set up`, click `provider-add-openai` and wait for `provider-setup-done-openai`; build progress is
    `provider-setup-openai` / `provider-setup-bar-openai`.) Expected: `provider-signin-flow-openai` shows a one-time code
    in `provider-signin-code-openai`; click `provider-signin-show-openai` if it is masked, then `provider-signin-go-openai`
    (`Copy code and open OpenAI`). Sign in on OpenAI's page, paste the code there and confirm. Back in Orcie the card shows
    `provider-signin-waiting-openai` (`Waiting for OpenAI. Keep this page open.`); wait until it disappears and
    `provider-state-openai` says `Signed in with ChatGPT`, with `providers-note` `Signed in to OpenAI.` Errors appear in
    `provider-signin-error-openai`.
  - **Gemini:** in `provider-gemini`, click `gemini-signin-start` (`Sign in with Google`). (If the row says `Not set up`,
    click `provider-add-gemini` and wait for `provider-setup-done-gemini`.) Expected: `gemini-signin-card` with
    `gemini-signin-open` (`Open Google's sign-in`); sign in with the Google account, copy the code Google shows, paste it
    into `gemini-code` and click `gemini-code-save` (`Sign in`). Expected: `provider-state-gemini` says `Signed in with
    Google` and `providers-note` says `Signed in to Gemini.` Errors appear in `gemini-signin-error`.
- **Test ids:** Settings: `settings-page`, `settings-title-section` = `AI providers`, `providers-section`, `provider-<id>`,
  `provider-state-<id>`, `providers-note`; per-provider ids above. After signing in, click `open-home` where visible (at
  390, use `back` until you reach the sidebar): back on
  `get-started`, `gs-step[data-step="provider"]` has `data-done="true"`, `gs-progress` reads `1 of 7 steps done...`, the
  `claude-banner` notice is gone, and the next highlighted step is Hire with `gs-hire` (`Ask HR to hire`).
- **Capture:** `226-s05-providers-1280.png` and `-390.png` showing the signed-in state and note (mask any code/token);
  `226-s05-home-provider-done-1280.png`. Include the provider name and time to sign in.
- **Pass when:** one provider shows signed in, no error alert remains, and Home checks off the provider step. If an error
  appears, capture the error line and `orcie logs -n 60`, then record fail.

### 6. Hire the first agent through HR

From Home click `gs-hire` (`Ask HR to hire`). This opens HR's DM with the agent plan beside it.

- **Expected screen (Web):** URL `/c/<hr-dm-id>`; chat header `chat-title` says `HR`; the right-hand panel `hire-plan` is
  visible with `hire-form` (HR's chat may show a note that HR now runs on your signed-in provider — expected). On a phone
  (390) the plan is a full overlay; that is expected. Fill the required fields:
  - `hire-name`: `Ada` (any name that is not `HR` or an existing agent);
  - `hire-role`: `Writer`;
  - `hire-purpose`: `Draft our blog posts`.
  Click `hire-submit` (`Send the plan to HR`). The plan panel closes (`hire-plan` goes away) and the request appears in
  HR's chat as a `message` (`Please hire an agent named Ada...`). HR replies in the chat through the real provider. If HR
  instead sends a proposed plan, the panel reopens with `hire-plan-from-hr` (`HR filled this in at ...`) and
  `hire-plan-note`; check the fields and click `hire-submit` again, or answer HR in `composer-input` until HR confirms the
  hire.
- **Test ids:** `hire-plan`, `hire-form`, `hire-name`, `hire-role`, `hire-purpose`, `hire-submit`, `plan-back`,
  `hire-cancel`; HR chat: `message-list`, `message`, `composer-input`, `composer-send`, `row-busy` while HR is working;
  sidebar: `conversation-item` (the new agent's row, with text `Ada`), `gs-step[data-step="hire"]` shows
  `data-done="true"` after returning Home, and `gs-progress` advances to `2 of 7 steps done...`. HR's own row is already in
  the sidebar and does not count as the first agent.
- **Capture:** `226-s06-hire-plan-1280.png` before submitting; `226-s06-hired-1280.png` and `-390.png` after the new agent
  appears in the sidebar and Home checks off Hire (mask nothing personal; the test name can be Ada). Note how long HR took.
- **Pass when:** a new `conversation-item` for `Ada` appears without reloading, HR's reply says it is hired, Home's Hire
  step is done, and no error banner or `row-busy` remains.

### 7. Send the agent a first message and get its answer

From Home click `gs-hello` (`Message Ada`) or the sidebar `conversation-item` for `Ada`.

- **Expected screen (Web):** URL `/c/<ada-dm-id>`; chat header `chat-title-name` says `Ada`; `composer-input` shows
  placeholder `Message Ada` at 1280 (`Message` at 390); the chat is empty or shows its start note. Type
  `What can you do for me?` and press Enter (on desktop) or click `composer-send` (on a phone). Your message appears in `message-list` as a `message`; while the agent
  works the header shows working status and a `stop` button (typing indicator). Within 60 seconds Ada's reply appears as a
  new `message` from Ada. There is no `provider-signed-out` notice, no error banner, and no "could not answer" line.
- **Test ids:** `chat-title`, `chat-title-name`, `conversation-status`, `message-list`, `message` (`data-seq`),
  `composer-input`, `composer-send`, `stop` while working; `provider-signed-out` must not appear.
- **Capture:** `226-s07-answer-1280.png` and `226-s07-answer-390.png` showing the question and Ada's reply; note the answer
  time. If there is no reply after 2 minutes, capture the screen and `orcie status`, `orcie doctor`, `orcie logs -n 60`.
- **Pass when:** Ada answers in the DM within 60 seconds with no error notice. This is the end state #226 asks for: signed
  in, first agent hired, first answer received.

### 8. Check the first-run checklist at the end

Go back to Home: click `open-home` (at 1280); at 390 press `back` to the sidebar, then tap `gs-phone` (`Get started
(4/7)`) to open the checklist.

- **Expected screen (Web):** `get-started` shows `gs-progress` `4 of 7 steps done...`; `gs-step` for `provider`, `hire`,
  `hello` and `answer` all have `data-done="true"`; the next highlighted step is two-factor with `gs-twofa`
  (`Set up two-factor`); the room and room-message steps remain open. The `claude-banner` notice is gone. Two-factor is **not** required for this walk; leave it
  for the next session if you like. On 390 the sidebar row reads `Get started (4/7)`.
- **Test ids:** `get-started`, `gs-progress`, `gs-step` (`data-step`, `data-done`), `gs-twofa`, `gs-room`, `gs-message`;
  `gs-phone` at 390.
- **Capture:** `226-s08-checklist-1280.png` and `226-s08-checklist-390.png`; also final `orcie status` (expect `Providers:
  <your provider>` and `Stack: running`) and `brew list --cask --versions orcie`.
- **Pass when:** the four guided steps are ticked from live state, the sidebar shows HR and Ada, and nothing in the page
  or Terminal shows an error.

### 9. Record the run

Post in #orcie-team (or where the release record asks) one line per step and one summary line with the cask version,
`top-version`/settings version and commit, the macOS version/architecture, who ran it, and the timings (engine start,
image build, provider sign-in, HR hire, first answer). Attach the captures listed above; keep the data folder in place
until the record is accepted. Do not paste any sign-in link token, provider token, user code or 2FA code.

**#226 passes when:** steps 1–8 all pass on a clean macOS user with only Homebrew: `brew install --cask
automapal/tap/orcie`, then `orcie setup` asks nothing, the printed link signs in, the provider page signs in, HR hires the
first agent, and the agent answers — all captured at 1280 and 390.
