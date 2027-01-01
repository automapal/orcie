// #885 acceptance audit [automapal-orcie-be-3]: hideArgSecrets' three gaps from QA of #191, as fixed by PR #887. One test per
// case of the issue; each gap is an it.fails, so closing it turns the test red until it becomes a plain it.
// Gaps (it.fails):
// - 1c (closed by Q113 [automapal-orcie-fe-3]: the views now pass VIEW_SECRET_SHORT_FLAGS): short flags are hidden only through the opt-in list `secretShortFlags`, and no view passed one (the server's found and
//   installed connector views, the web's command line), so `-p hunter2` and `-k sk-live-xxx` showed where args are shown.
// - 2f: fixed in Q114 [automapal-orcie-fe], base 36a966623: a whole arg of 24+ letters and digits, with both, is hidden too.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ARG_HIDDEN as H, argSecretValues, hideArgSecrets, VIEW_SECRET_SHORT_FLAGS } from "../src/index.js";

const repo = join(import.meta.dirname, "../../..");
const src = (p: string) => readFileSync(join(repo, p), "utf8");
/** Each line of a file that hides an args list (not a URL) with `hideArgSecrets(`. */
const calls = (p: string) => src(p).split("\n").filter((l) => /hideArgSecrets\((?:[\w.]+\.)?args\b/.test(l));
const VIEWS = ["packages/server/src/domain/mcp-connectors.ts", "packages/server/src/adapters/http/server.ts", "apps/web/src/ConnectorsSection.tsx"];

describe("#885 audit: hideArgSecrets", () => {
  it("1a. -p 5432 stays as it is by default, and so does a short flag's value", () => {
    expect(hideArgSecrets(["-p", "5432", "-p", "hunter2", "-k", "v"])).toEqual(["-p", "5432", "-p", "hunter2", "-k", "v"]);
  });

  it("1b. a short flag on the opt-in list has its value hidden (-k v, -k=v), and other short flags stay", () => {
    expect(hideArgSecrets(["-p", "5432", "-k", "sk-live-xxx", "-k=sk-live-xxx"], { secretShortFlags: ["-k"] })).toEqual(["-p", "5432", "-k", H, `-k=${H}`]);
    expect(hideArgSecrets(["-p", "hunter2"], { secretShortFlags: ["-p"] })).toEqual(["-p", H]);
    expect(argSecretValues(["-k", "sk-live-xxx", "-k=sk-live-yyy"], { secretShortFlags: ["-k"] })).toEqual(expect.arrayContaining(["sk-live-xxx", "sk-live-yyy"]));
  });

  // Closed by Q113 [automapal-orcie-fe-3]
  it("1c. every view passes a short-flag list, so -k sk-live-xxx is hidden and -p 5432 stays", () => {
    const all = VIEWS.flatMap(calls);
    expect(all.length).toBe(3);
    for (const l of all) expect(l).toMatch(/secretShortFlags|hideArgSecrets\([^)]*,\s*\w/);
    expect(hideArgSecrets(["-p", "5432", "-k", "sk-live-xxx", "-k=sk-live-xxx"], { secretShortFlags: VIEW_SECRET_SHORT_FLAGS })).toEqual(["-p", "5432", "-k", H, `-k=${H}`]);
  });

  it("2a. a real-shaped token in a URL's path is hidden (Slack webhook, Telegram bot), short or all-letter segments stay", () => {
    expect(hideArgSecrets(["https://hooks.example.com/services/T0123ABCD/B0123ABCD/abcdEFGH1234ijklMNOP5678"]))
      .toEqual([`https://hooks.example.com/services/T0123ABCD/B0123ABCD/${H}`]);
    expect(hideArgSecrets(["https://api.example.com/bot123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11/getMe"])).toEqual([`https://api.example.com/${H}/getMe`]);
    expect(hideArgSecrets(["https://api.example/v1/repos/acme/some-quite-long-repository-name"])).toEqual(["https://api.example/v1/repos/acme/some-quite-long-repository-name"]);
  });

  it("2b. a URL with no scheme has its login hidden and its host kept; git@ and npm @scope args stay", () => {
    expect(hideArgSecrets(["user:pw@db.example.com", "--db=app:hunter2@10.0.0.5:5432/app"])).toEqual([`${H}@db.example.com`, `--db=${H}@10.0.0.5:5432/app`]);
    expect(hideArgSecrets(["git@github.com:acme/repo.git", "@acme/mcp@1"])).toEqual(["git@github.com:acme/repo.git", "@acme/mcp@1"]);
  });

  it('2c. a JSON arg has its values under secret keys hidden ({"apiKey":"..."}), other keys as written', () => {
    expect(hideArgSecrets(['{"apiKey":"...","region":"eu","api_key": 123}'])).toEqual([`{"apiKey":"${H}","region":"eu","api_key": "${H}"}`]);
  });

  it("2d. a bare well-known token is hidden on its own; other bare words stay", () => {
    expect(hideArgSecrets(["ghp_" + "a1".repeat(18), "sk-proj-abcdefghijklmnop", "mcp-server-github", "sk-short"])).toEqual([H, H, "mcp-server-github", "sk-short"]);
  });

  it("2e. the issue's own path examples (…/T000/B000/XXXX, …/botTOKEN/getMe) are hidden, whatever the token's shape", () => {
    expect(hideArgSecrets(["https://hooks.example.com/services/T000/B000/XXXX"])).toEqual([`https://hooks.example.com/services/T000/B000/${H}`]);
    expect(hideArgSecrets(["https://api.example.com/botTOKEN/getMe"])).toEqual([`https://api.example.com/${H}/getMe`]);
    expect(argSecretValues(["https://hooks.example.com/services/T000/B000/XXXX", "https://api.example.com/botTOKEN/getMe"])).toEqual(expect.arrayContaining(["XXXX", "botTOKEN"]));
    // what only looks like them stays: a lowercase word after /bot, a bot segment deeper in the path, services without T…/B…
    expect(hideArgSecrets(["https://shop.example/bottles/list", "https://x.example/api/botV2/run", "https://x.example/services/team/build/log", "https://x.example/services/v1/B2/log"]))
      .toEqual(["https://shop.example/bottles/list", "https://x.example/api/botV2/run", "https://x.example/services/team/build/log", "https://x.example/services/v1/B2/log"]);
  });

  // Was a gap: fixed in Q114 [automapal-orcie-fe], base 36a966623 (BARE_TOKEN in agents.ts).
  it("2f. a bare token with no well-known prefix is hidden; names, paths, short or one-kind strings stay", () => {
    expect(hideArgSecrets(["abcd1234efgh5678ijkl9012mnop"])).toEqual([H]);
    expect(argSecretValues(["abcd1234efgh5678ijkl9012mnop"])).toEqual(["abcd1234efgh5678ijkl9012mnop"]);
    const keep = ["mcp-server-github", "@modelcontextprotocol/server-filesystem", "/home/me/projects2024/notes", "abcd1234efgh5678ijkl", // 20: short
      "abcdefghijklmnopqrstuvwxyzab", "123456789012345678901234", "server_postgres_2024_edition_v2"];
    expect(hideArgSecrets(keep)).toEqual(keep);
  });

  it("3. --api-key -abc123 hides the value; what reads as the next flag (--verbose, -v, --port=1) stays", () => {
    expect(hideArgSecrets(["--api-key", "-abc123", "--port", "8080"])).toEqual(["--api-key", H, "--port", "8080"]);
    expect(hideArgSecrets(["--token", "--verbose", "--token", "-v", "--token", "--port=1"])).toEqual(["--token", "--verbose", "--token", "-v", "--token", "--port=1"]);
    expect(argSecretValues(["--api-key", "-abc123"])).toContain("-abc123");
  });

  it("4. hiding twice changes nothing for every case above, as the web hides again what the server hid", () => {
    const args = ["-p", "5432", "-k", "sk-live-xxx", "-k=v", "https://hooks.example.com/services/T0123ABCD/B0123ABCD/abcdEFGH1234ijklMNOP5678",
      "user:pw@db.example.com", '{"apiKey":"...","api_key": 123}', "ghp_" + "a1".repeat(18), "--api-key", "-abc123", "--token", "--verbose"];
    for (const o of [{}, { secretShortFlags: ["-k"] }]) {
      const once = hideArgSecrets(args, o);
      expect(hideArgSecrets(once, o)).toEqual(once);
      expect(argSecretValues(once, o)).toEqual([]);
    }
  });
});
