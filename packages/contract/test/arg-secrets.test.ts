// #191: a local MCP server's args as shown hide a URL's login and query, a key/token/secret/password flag's value and an auth header's value.
// Author: [automapal-orcie-be-3]
import { describe, expect, it } from "vitest";
import { ARG_HIDDEN as H, argSecretValues, hideArgSecrets } from "../src/index.js";

describe("#191 hideArgSecrets", () => {
  it("hides a URL's user name, password, query and fragment, keeping its scheme, host and path", () => {
    expect(hideArgSecrets(["postgresql://app:hunter2@db.example:5432/app?sslmode=require#x"])).toEqual([`postgresql://${H}@db.example:5432/app?${H}#${H}`]);
    expect(hideArgSecrets(["https://api.example/v1?key=abc"])).toEqual([`https://api.example/v1?${H}`]);
    expect(hideArgSecrets(["--db=redis://:pw@cache.example"])).toEqual([`--db=redis://${H}@cache.example`]);
    expect(hideArgSecrets(["https://api.example/v1"])).toEqual(["https://api.example/v1"]);
  });
  it("hides the value of a key/token/secret/password flag, in --flag=v and --flag v form", () => {
    expect(hideArgSecrets(["--api-key=BSA1", "--token", "t0k", "-p", "5432", "--client-secret", "s", "--password=x", "--auth", "Bearer z"]))
      .toEqual([`--api-key=${H}`, "--token", H, "-p", "5432", "--client-secret", H, `--password=${H}`, "--auth", H]);
    expect(hideArgSecrets(["--accessToken=a", "--GITHUB_TOKEN", "b"])).toEqual([`--accessToken=${H}`, "--GITHUB_TOKEN", H]);
  });
  it("hides an env-style NAME=value whose name is a secret's", () => {
    expect(hideArgSecrets(["DB_PASSWORD=pw", "API_KEY=k", "LOG_LEVEL=debug"])).toEqual([`DB_PASSWORD=${H}`, `API_KEY=${H}`, "LOG_LEVEL=debug"]);
  });
  it("leaves a flag that takes no value, and the next flag after a secret one, as they are", () => {
    expect(hideArgSecrets(["-y", "@acme/mcp@1", "--token", "--verbose", "--port", "8080"])).toEqual(["-y", "@acme/mcp@1", "--token", "--verbose", "--port", "8080"]);
  });
  it("hides an auth/key/token/cookie header's value and keeps its name (--header, -H, --header=, mcp-remote style)", () => {
    expect(hideArgSecrets(["-y", "mcp-remote", "https://mcp.example/sse", "--header", "Authorization: Bearer x"]))
      .toEqual(["-y", "mcp-remote", "https://mcp.example/sse", "--header", `Authorization: ${H}`]);
    expect(hideArgSecrets(["-H", "X-Api-Key: k", "--header=Authorization: Bearer x", "--header", "Authorization:${AUTH_HEADER}"]))
      .toEqual(["-H", `X-Api-Key: ${H}`, `--header=Authorization: ${H}`, "--header", `Authorization:${H}`]);
    expect(hideArgSecrets(["--header", "x-access-token:  t", "-H", "Cookie: sid=1", "--header", "Proxy-Authorization: Basic YTpi=="]))
      .toEqual(["--header", `x-access-token:  ${H}`, "-H", `Cookie: ${H}`, "--header", `Proxy-Authorization: ${H}`]);
  });
  it("leaves other headers, and a URL whose scheme has a secret word, as they are", () => {
    expect(hideArgSecrets(["--header", "Content-Type: application/json", "-H", "Accept: */*", "--header=User-Agent: x"]))
      .toEqual(["--header", "Content-Type: application/json", "-H", "Accept: */*", "--header=User-Agent: x"]);
    expect(hideArgSecrets(["tokenhub://h/p"])).toEqual(["tokenhub://h/p"]);
  });
  it("hiding twice gives the same result (the web hides what the server already hid)", () => {
    const args = ["postgresql://a:b@h/d?x=1", "--token", "t", "--key=k", "SECRET=s", "--header", "Authorization: Bearer x", "--header=X-Api-Key: k"];
    expect(hideArgSecrets(hideArgSecrets(args))).toEqual(hideArgSecrets(args));
  });
  // #191 QA: `.` stops at a newline, so a value with one was shown whole.
  it("hides a multi-line header, flag or NAME= value whole", () => {
    expect(hideArgSecrets(["--header", "Authorization: Bearer x\nfoo", "--header=X-Api-Key: k\r\nX: y", "--api-key=a\nb", "API_TOKEN=a\nb"]))
      .toEqual(["--header", `Authorization: ${H}`, `--header=X-Api-Key: ${H}`, `--api-key=${H}`, `API_TOKEN=${H}`]);
  });
  it("argSecretValues gives every value hideArgSecrets hides (and a header's token), longest first, and no others", () => {
    const v = argSecretValues(["-y", "@acme/mcp@1", "pg://u:pw1@db.example/a?k=q1&x=2#f", "--token", "t0k", "--api-key=BSA1", "-H", "Authorization: Bearer hx", "--port", "80"]);
    expect(v).toEqual(expect.arrayContaining(["u:pw1", "u", "pw1", "k=q1&x=2", "k=q1", "q1", "x=2", "2", "f", "t0k", "BSA1", "Bearer hx", "hx"]));
    for (const x of ["-y", "@acme/mcp@1", "80", "db.example", "Authorization"]) expect(v).not.toContain(x);
    expect(v.map((x) => x.length)).toEqual([...v.map((x) => x.length)].sort((a, b) => b - a));
    expect(argSecretValues(hideArgSecrets(["--token", "t", "--key=k"]))).toEqual([]);
  });
});
