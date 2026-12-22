// #680 slice 1 [automapal-orcie-be-2]: every package's tests as vitest projects, so one target runs on its own:
//   tools/test-target.sh packages/server        (server/peers, server/listeners, server/units)
//   tools/test-target.sh server/units           (one project by name)
// The issue asked for vitest.workspace.ts; Vitest 4 removed that file in favour of `test.projects` here.
// Each package keeps its own config (timeouts, env), and `npm test` in a package still runs that package's whole folder.
// packages/server's flat test/ is split by test/test-groups.ts until its files move into leaf folders (#680 step 4).
import { defineConfig } from "vitest/config";
import { SERVER_GROUPS, serverTestGroups } from "./packages/server/test/test-groups.ts";

const server = serverTestGroups(new URL("./packages/server/", import.meta.url).pathname);

/** A project named after its folder's last part, on that package's own config (none: vitest's defaults). */
const pkg = (dir: string, config: string | false, name = dir.split("/").pop()!, include?: string[]) => ({
  extends: config ? `./${dir}/${config}` : false,
  root: `./${dir}`,
  test: { name, ...(include ? { include } : {}) },
});

export default defineConfig({
  test: {
    projects: [
      pkg("packages/agent", "vitest.config.ts"),
      pkg("packages/cloud", "vitest.config.ts"),
      pkg("packages/contract", false),
      pkg("packages/relay", "vitest.config.ts"),
      pkg("apps/web", "vite.config.ts"),
      ...SERVER_GROUPS.map((g) => pkg("packages/server", "vitest.config.ts", `server/${g}`, server[g])),
    ],
  },
});
