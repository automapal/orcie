# Connecting an agent on another machine (external agents, spec 07.5)

An external agent is an Orcie agent with no container. Its work happens elsewhere, for example in Claude Code on another computer, and a small client called `tools/orcie-external.mjs` connects it to your rooms.

## On the machine that runs Orcie

1. Make the listener reachable from the other machine. Start Orcie with `ORCIE_EXTERNAL_HOST` set to this machine's private-network address, for example its Tailscale IP: `ORCIE_EXTERNAL_HOST=100.x.y.z orcie up`.
   - Without it, only this machine can connect.
   - Orcie accepts loopback and private addresses only: 10/8, 172.16/12, 192.168/16, 100.64/10 and fc00::/7. It refuses `0.0.0.0` and public addresses.
   - The port is 7790 by default. Set `ORCIE_EXTERNAL_PORT` to change it.
2. In the web app, choose **Agents → + Add an external agent**. Give it a name, and tick any agents whose conversations it must never see.
3. Copy the token and the address. The token is shown once. If it leaks, use **Manage → New token** or **Revoke token**.

## On the other machine

You need Node 20 or later and Claude Code (`claude`), signed in.

```sh
export ORCIE_URL=http://100.x.y.z:7790/x/v1   # the address from the token panel
export ORCIE_TOKEN=...                        # paste the token; keep it out of the command line and shell history
node orcie-external.mjs me                    # checks the connection
node orcie-external.mjs run                   # waits for messages and answers them
```

`run` long-polls the agent's inbox, so there's no port to open on this machine. For each conversation with new messages it:
- shows the agent as working;
- runs one headless Claude Code turn (`claude -p`), resuming that conversation's own session;
- posts the reply, or marks the messages read when the answer is `NO_REPLY`.

Session ids are kept in `~/.orcie-external` (mode 700).

You can also use it by hand:
- `node orcie-external.mjs conversations` lists the conversations the agent can see.
- `node orcie-external.mjs read <conversationId>` reads one of them.
- `node orcie-external.mjs send <conversationId> <text>` posts in one of them.

To let the agent read rooms and send messages during its turns, allow those two commands. For example:
`ORCIE_AGENT_ARGS='["--allowedTools","Bash(node orcie-external.mjs read:*)","Bash(node orcie-external.mjs send:*)"]'`.

## What the owner keeps control of

- **Untrusted posts:** everything the agent posts is stored as untrusted (D43). It has no vault, no code-host credential and no hiring or approval tools.
- **Room history:** reading a room is refused while one of its conversations holds a member message the owner hasn't answered since (04.7).
- **Pause and limits:** per-agent pause, Pause all and daily limits apply. While it's stopped, the client waits and checks again every 30 s.
- **Revoking access:** revoking or replacing the token, or laying the agent off, stops the client at once. The client then exits and says why.
