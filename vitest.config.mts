// #680 slice 1 [automapal-orcie-be-2]: every package's tests as vitest projects, so one target runs on its own:
//   tools/test-target.sh packages/server        (server/<folder> for each GROUP_FOLDERS entry of packages/server/test/test-groups.ts, and server/units)
//   tools/test-target.sh server/units           (one project by name)
// The issue asked for vitest.workspace.ts; Vitest 4 removed that file in favour of `test.projects` here.
// Each package keeps its own config (timeouts, env), and `npm test` in a package still runs that package's whole folder.
// packages/server's flat test/ is split by test/test-groups.ts until its files move into leaf folders (#680 step 4).
// apps/web's tests sit in leaf folders (#680 step 3 [automapal-orcie-fe]): each folder of apps/web/test is a project web/<folder>,
//   tools/test-target.sh apps/web/test/chat  (web/chat only)    tools/test-target.sh apps/web  (every web/* project)
import { readdirSync } from "node:fs";
import { defineConfig } from "vitest/config";
import { SERVER_GROUPS, serverTestGroups } from "./packages/server/test/test-groups.ts";

const server = serverTestGroups(new URL("./packages/server/", import.meta.url).pathname);
const WEB_GROUPS = readdirSync(new URL("./apps/web/test/", import.meta.url), { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .sort();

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
      pkg("packages/contract", "vitest.config.ts"),
      pkg("packages/plugin-sdk", "vitest.config.ts"),
      pkg("packages/relay", "vitest.config.ts"),
      ...WEB_GROUPS.map((g) => pkg("apps/web", "vite.config.ts", `web/${g}`, [`test/${g}/**/*.{test,spec}.?(c|m)[jt]s?(x)`])),
      ...SERVER_GROUPS.map((g) => pkg("packages/server", "vitest.config.ts", `server/${g}`, server[g])),
    ],
  },
});
