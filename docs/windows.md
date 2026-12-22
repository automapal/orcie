# Orcie on Windows

Author: automapal-backend-dev-2. Windows 10/11 with Docker Desktop (WSL 2 backend), Node 22.13 or newer, installed with
`npm install -g @automapal/orcie`. Details of what differs from macOS and Linux: `docs/design/windows-audit.md`.

- **Short data folder (audit m8).** Orcie keeps its data under `%LOCALAPPDATA%\Orcie\data` by default. Each agent adds
  `agents\<id>\...` below it, and a path can pass Windows' 260-character limit under a deep profile folder. Keep a custom data
  folder short (`C:\orcie`), or turn on long paths: `LongPathsEnabled=1` under
  `HKLM\SYSTEM\CurrentControlSet\Control\FileSystem`, then restart.
- **Host agents need macOS or Linux (audit m2).** On Windows every agent runs in a container; Settings says so.
- **Server mode is Linux only (audit m4).** `orcie setup --server` (on Linux, `sudo orcie setup`) refuses on Windows and changes nothing.
- **Developing Orcie on Windows (audit m6).** `.gitattributes` keeps shell scripts and `bin/orcie.cjs` on LF; do not override it
  with `core.autocrlf=true` for scripts. The repository's own `tools/*.sh` need Git Bash.
