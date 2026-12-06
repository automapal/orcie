# Installer acceptance check (D79)

Owner: automapal-pm. Mac only: needs a brand-new macOS user account with only Homebrew installed.
Each step records who ran it, the exact terminal text, and pass/fail/skip. Never paste passwords or tokens.

## The pass test
1. `brew install --cask automapal/tap/orcie` brings node, colima, docker and docker-buildx by itself. No other install step.
2. `orcie setup` asks one question: the Claude or ChatGPT sign-in. No size question, and no Y/n about Colima, Docker or Node.
3. Setup opens the browser at Orcie, signed in. A "(PM check)" message to HR gets a reply within 2 minutes.
4. No sudo or admin password at any point. Nothing is deleted.

## Checks on the same run
5. Progress is in plain words with times ("Starting Orcie's engine... 40 s"). "container runtime", "daemon" and "context" never appear. An error says what to do in one sentence.
6. Sizing: the Colima profile "orcie" is sized by the D75 function and matches Settings -> Docker VM. Setup prints one line, for example "Orcie uses 4 CPUs, 8 GB memory and 60 GB disk; change it any time in Settings -> Docker VM." `--vm-type vz` only on macOS 13+.
7. Existing Docker: with Docker Desktop or OrbStack already there, setup uses it (starts it if stopped, waits up to 2 min) and creates no Colima profile.
8. Reboot or login: Orcie works without any command (autostart starts the Colima profile).
9. ~/.docker/config.json: other keys (auths, credsStore, cliPluginsExtraDirs entries) survive. Broken JSON is left untouched with a manual line printed. Contents are never printed.
10. Unattended (no terminal): `orcie up` does not hang and prints the fix line for anything it cannot do.
11. Apple silicon: `docker` is found in /opt/homebrew/bin right after the brew install.
12. Git clone: one yes per item offers remain (Node < 22, git, claude CLI), each with yes and no.
13. Linux: exact commands printed (sudo needed), never run.
14. A cancelled or failed run leaves nothing half-installed, and running setup again recovers.
15. Docker context: after setup, `docker context ls` shows the `orcie` profile's context (`colima-orcie`) as active, and `docker ps` answers. (Added by the PM in the room after the paste.)

The PM cannot run steps 1-12 and 15 (Linux container, no Mac). Whoever runs them (commander or the owner) reports them as theirs.
