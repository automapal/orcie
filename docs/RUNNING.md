# Running Orcie locally

Prerequisites: Node.js 22 or newer and git. For real agents also Docker (running) and the Claude command-line tool
(`npm install -g @anthropic-ai/claude-code`). Setup checks all of this, tells you what is missing and never installs anything.

```
npm install
npm run setup            # real agents: asks for a port, signs you in to Claude, builds the image, starts the server
npm run setup -- --fake  # no Docker, no AI account: a scripted echo provider, for trying it out and for CI
```

Setup is safe to re-run. It ends by printing the local address (loopback only, port 8088 by default) and a one-time sign-in link.

| Command | What it does |
|---|---|
| `npm run status` | running or stopped, address, mode, release, signed-in providers |
| `npm run up` | starts the server in the background from this checkout |
| `npm run down` | stops the server and the agent containers (agent storage and conversations are kept) |
| `npm run signin` | prints a fresh one-time sign-in link |
| `npm run provider -- list` / `signin claude [--paste]` / `remove claude` | manage the AI login. If the Claude tool's output holds no token we recognise, you are asked to paste it (not shown, not logged); `--paste` skips the tool and asks straight away |

Settings and data live in `.data/local` (override with `ORCIE_DATA_DIR`): `settings.json`, the database, one folder per agent,
`credentials/` (one file per token, mode 600), `server.log`. Containers are named `orcie-<workspace>-<agent>`.
