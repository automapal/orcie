// #642 slice 3: the connector sidecar's main process. Author: [automapal-orcie-be-2]
// It only keeps the container up: each MCP server runs per call under ctl.mjs (`docker exec -i`), so nothing lives here.
setInterval(() => {}, 1 << 30);
for (const s of ["SIGTERM", "SIGINT"]) process.on(s, () => process.exit(0));
