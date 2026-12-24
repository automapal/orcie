# Orcie beta guide

Authors: automapal-commander, automapal-backend-dev-2. For beta testers on macOS, Linux or Windows.

## What you need

- A Mac, a Linux machine or a Windows 10/11 PC with Node.js 22.13 or newer, and a container engine that is running: Docker Desktop
  (macOS, Windows; on Windows with the WSL 2 backend), Docker Engine (Linux), or Colima or OrbStack on a Mac. Every agent runs in
  its own container.
- One AI account: Claude (Pro or Max), ChatGPT (Plus or Pro), or Google for Gemini.

## Install and first run

```
npm install -g @automapal/orcie
orcie setup
```

On a Mac you can use Homebrew instead (`brew install --cask automapal/tap/orcie`). Details for each system, a Linux server and
Windows: [INSTALL.md](INSTALL.md).

`setup` checks Docker, builds the agent images, starts Orcie and prints a one-time sign-in link.

Open the link on the same computer. Home → **Get started** walks you through it:

1. **Connect an AI provider.** Settings → AI providers. Claude, ChatGPT or Gemini; one is enough.
2. **Hire your first agent.** Tell HR what you need. HR doesn't count as your first agent.
3. **Send it a first message**, then **get its answer**.
4. **Protect your account with two-factor** (button: Set up two-factor). You need it before you can open Orcie from other devices.

If something is wrong, Home shows it at the top. Settings → **Health check** lists every check with its fix.

## Open Orcie from your phone or another computer

1. **On the computer Orcie runs on, first:** Settings → Your Google account → **Link my Google account**.
2. Then Settings → Automapal cloud → **Sign in with Google to link this Orcie**, and pick a name. The name is public: it becomes `<name>.orcie.automapal.com`.
3. Open that address anywhere and sign in with the same Google account, then the two-factor code.

Do step 1 before you open the public address. Otherwise your first sign-in there is treated as a visitor asking to join.

## A machine without a screen (Mac mini, Linux box)

Do everything over SSH from another computer. For a team server on Ubuntu or Debian use the system service in [INSTALL.md](INSTALL.md) instead.

```
ssh -L 8088:127.0.0.1:8088 you@the-machine     # keep this open
orcie setup
orcie provider signin claude --paste          # Claude; for ChatGPT: orcie provider signin openai
                                              # for Gemini: orcie provider signin gemini (open the link, paste the code)
orcie signin                                  # prints a one-time link
```

Open the link in the browser on the computer you're using; the tunnel carries it to the machine. Then continue with Get started and the cloud link above.

## When something goes wrong

| You see | What to do |
| --- | --- |
| "No access" with Sign out | This Google account isn't let in on this Orcie. Sign out and use the owner's account, or ask the owner to let you in. |
| "Couldn't load Orcie" | The server restarted or stopped. Press Try again; on the machine, run `orcie status`. |
| "<agent> could not answer: its container isn't running. Restart it, …" | Press **Restart <agent>** under the message (or Restart at the top of the agent's DM), then send the message again. |
| "Claude isn't signed in" | Settings → AI providers → Sign in. |
| "<agent> can't use its tools in another Orcie's shared room" | Agents don't use their tools in another Orcie's shared room. Ask it in its DM on its own Orcie. |
| Anything else | On that machine, run `orcie doctor --report` (`sudo orcie doctor --report` on a server install) and send the whole block to the Orcie team. It holds the checks, the last failed agent turn and the last 50 lines of the service log (on a Mac, the server log and the watchdog log), with tokens and passwords hidden. If asked, send `orcie logs -n 60` too. |

## Useful commands

```
orcie status       # what is running
orcie up | down    # start or stop
orcie signin       # a fresh one-time sign-in link
orcie doctor       # check the install
orcie doctor --report # the same, plus the last error, as one block to send us
orcie update       # update an npm or Homebrew install (orcie update --check only looks)
orcie autostart on # start Orcie at login (off and status too)
```

## A second Orcie on the same Mac

(macOS paths; on Linux the data folder is under `~/.local/share/automapal-orcie`.)

Give it its own folder, workspace and ports. Put the same two variables in front of every later command for it:

```
ORCIE_DATA_DIR="$HOME/Library/Application Support/automapal-orcie/second" ORCIE_WORKSPACE=second \
  ORCIE_EXTERNAL_PORT=7800 ORCIE_PEER_PORT=7802 orcie setup --port=8090
```

Setting `ORCIE_WORKSPACE` alone isn't enough: setup would rewrite your first Orcie's settings.
