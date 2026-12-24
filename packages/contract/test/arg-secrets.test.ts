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
    const v = argSecretValues(["-y", "@acme/mcp@1", "pg://user:pass1@db.example/a?key=qv12&xx=2345#frag", "--token", "t0k3n", "--api-key=BSA1", "-H", "Authorization: Bearer hx99", "--port", "80"]);
    expect(v).toEqual(expect.arrayContaining(["user:pass1", "user", "pass1", "key=qv12&xx=2345", "key=qv12", "qv12", "xx=2345", "2345", "frag", "t0k3n", "BSA1", "Bearer hx99", "hx99"]));
    for (const x of ["-y", "@acme/mcp@1", "80", "db.example", "Authorization"]) expect(v).not.toContain(x);
    expect(v.map((x) => x.length)).toEqual([...v.map((x) => x.length)].sort((a, b) => b - a));
    expect(argSecretValues(hideArgSecrets(["--token", "t", "--key=k"]))).toEqual([]);
  });
});

// #885: the gaps QA found in #191's heuristics. Author: [automapal-orcie-be-4]
describe("#885 hideArgSecrets", () => {
  it("hides a secret flag's value that starts with \"-\", and keeps what reads as the next flag", () => {
    expect(hideArgSecrets(["--api-key", "-abc123", "--port", "8080"])).toEqual(["--api-key", H, "--port", "8080"]);
    expect(hideArgSecrets(["--token", "-_x9", "--secret", "--x-y"])).toEqual(["--token", H, "--secret", "--x-y"]);
    expect(hideArgSecrets(["--token", "--verbose", "--token", "-v", "--token", "--port=1"])).toEqual(["--token", "--verbose", "--token", "-v", "--token", "--port=1"]);
  });
  it("hides a short flag's value only when the flag is on the opt-in list, so -p 5432 stays by default", () => {
    expect(hideArgSecrets(["-p", "5432", "-k", "sk-live-xxx"])).toEqual(["-p", "5432", "-k", "sk-live-xxx"]);
    expect(hideArgSecrets(["-p", "hunter2", "-k", "-x1", "-k=v", "-p", "-v"], { secretShortFlags: ["-p", "-k"] }))
      .toEqual(["-p", H, "-k", H, `-k=${H}`, "-p", "-v"]);
    expect(hideArgSecrets(["-k", "v", "-p", "5432"], { secretShortFlags: ["-k"] })).toEqual(["-k", H, "-p", "5432"]);
  });
  it("hides a URL path segment that reads as a token, and keeps short or all-letter ones", () => {
    expect(hideArgSecrets(["https://hooks.example.com/services/T0123ABCD/B0123ABCD/abcdEFGH1234ijklMNOP5678"]))
      .toEqual([`https://hooks.example.com/services/T0123ABCD/B0123ABCD/${H}`]);
    expect(hideArgSecrets(["https://api.example.com/bot123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw/getMe?x=1"]))
      .toEqual([`https://api.example.com/${H}/getMe?${H}`]);
    expect(hideArgSecrets(["--url=https://h.example/api/webhooks/123/abcdefghijklmnopqrstuvwxyz0123456789"])).toEqual([`--url=https://h.example/api/webhooks/123/${H}`]);
    expect(hideArgSecrets(["https://api.example/v1/repos/acme/some-quite-long-repository-name", "https://h.example:8443/a/b"]))
      .toEqual(["https://api.example/v1/repos/acme/some-quite-long-repository-name", "https://h.example:8443/a/b"]);
  });
  it("hides the login of a URL with no scheme, keeping the host", () => {
    expect(hideArgSecrets(["user:pw@db.example.com", "--db=app:hunter2@10.0.0.5:5432/app"])).toEqual([`${H}@db.example.com`, `--db=${H}@10.0.0.5:5432/app`]);
    expect(hideArgSecrets(["-y", "@acme/mcp@1", "git@github.com:acme/repo.git", "a:b"])).toEqual(["-y", "@acme/mcp@1", "git@github.com:acme/repo.git", "a:b"]);
  });
  it("hides a JSON arg's string values under secret keys, the rest as written", () => {
    expect(hideArgSecrets(['{"apiKey":"k1", "region": "eu", "auth": {"bearer_token" : "t\\"x"}, "Cookie":"s"}']))
      .toEqual([`{"apiKey":"${H}", "region": "eu", "auth": {"bearer_token" : "${H}"}, "Cookie":"${H}"}`]);
    expect(hideArgSecrets(['{"url":"https://u:p@h.example/x","name":"n"}'])).toEqual([`{"url":"https://${H}@h.example/x","name":"n"}`]);
  });
  it("hides a well-known token on its own or after NAME=, and keeps other bare strings", () => {
    const gh = "ghp_" + "a1".repeat(18), jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln";
    expect(hideArgSecrets([gh, "sk-proj-abcdefghijklmnop", "xoxb-123-456-abc", "AKIA" + "ABCDEFGHIJKLMNOP", jwt, "--foo=" + gh, "TEAM=" + jwt]))
      .toEqual([H, H, H, H, H, `--foo=${H}`, `TEAM=${H}`]);
    expect(hideArgSecrets(["mcp-server-github", "sk-short", "skeleton-key-loader", "/data/x.json"])).toEqual(["mcp-server-github", "sk-short", "skeleton-key-loader", "/data/x.json"]);
  });
  it("hiding twice gives the same result for each new case", () => {
    const opts = { secretShortFlags: ["-k"] };
    const args = ["--api-key", "-abc123", "-k", "v", "-k=v", "https://h.example/services/T1/B1/abcdEFGH1234ijklMNOP5678", "u:p@h.example",
      '{"apiKey": "k", "u": "https://a:b@h.example/x?y"}', "ghp_" + "a1".repeat(18), "X=sk-proj-abcdefghijklmnop", "--db=u:p@h.example"];
    expect(hideArgSecrets(hideArgSecrets(args, opts), opts)).toEqual(hideArgSecrets(args, opts));
    expect(hideArgSecrets(hideArgSecrets(args))).toEqual(hideArgSecrets(args));
  });
});

// #885 on #191: the error-text cleaner gets every value the view now hides. Author: [automapal-orcie-be-4]
describe("#885 argSecretValues", () => {
  it("gives the values of each #885 case, and none of what stays shown", () => {
    const tok = "ghp_" + "a1".repeat(12);
    const seg = "T00000000B00000000XXXXXXXXXXXXXXXX1";
    const args = ["--api-key", "-abc123", "--token", "--verbose", "-k", "kv01", "-p", "5432", `https://hooks.example/services/${seg}`,
      "u2:pw22@db.example", '{"apiKey":"jv01","name":"n"}', tok, `GH=${tok}x`];
    const v = argSecretValues(args, { secretShortFlags: ["-k"] });
    expect(v).toEqual(expect.arrayContaining(["-abc123", "kv01", seg, "u2:pw22", "pw22", "jv01", tok, `${tok}x`]));
    for (const x of ["--verbose", "5432", "services", "db.example", "n", "hooks.example"]) expect(v).not.toContain(x);
    expect(argSecretValues(["-k", "kv01"])).not.toContain("kv01");
    expect(argSecretValues(hideArgSecrets(args, { secretShortFlags: ["-k"] }), { secretShortFlags: ["-k"] })).toEqual([]);
  });
});

// #191: follow-ups to #947 from the lead's review. Author: [automapal-orcie-be]
describe("#191 hideArgSecrets: multi-line values and word boundaries", () => {
  it("hides a flag's NAME=value whose value spans lines", () => {
    const args = ["--env=PASSWORD=ab\ncd", "--env=TOKEN=x\r\ny"];
    expect(hideArgSecrets(args)).toEqual([`--env=PASSWORD=${H}`, `--env=TOKEN=${H}`]);
    expect(argSecretValues(args)).toEqual(expect.arrayContaining(["ab\ncd", "x\r\ny"]));
    expect(argSecretValues(hideArgSecrets(args))).toEqual([]);
  });
  it("needs a boundary after the word when the name starts with it", () => {
    expect(hideArgSecrets(["PASSWORD=p", "TOKEN_2=t", "KEY_ID=k", "AUTH=a", "--env=KEY_FILE=f"]))
      .toEqual([`PASSWORD=${H}`, `TOKEN_2=${H}`, `KEY_ID=${H}`, `AUTH=${H}`, `--env=KEY_FILE=${H}`]);
    const kept = ["AUTHOR=jane", "KEYBOARD=us", "TOKENIZER=bpe", "--env=AUTHOR=jane", "SECRETARY=x"];
    expect(hideArgSecrets(kept)).toEqual(kept);
  });
});

// QA-1 on #191: post-merge review of #912. Author: [automapal-orcie-be]
describe("QA-1 on #191: hideArgSecrets after #912", () => {
  const gh = "ghp_" + "a1".repeat(18), sk = "sk-ant-api03-" + "b2".repeat(10);
  it("hides NAME=value when the name starts with the secret word, and after a flag's =", () => {
    expect(hideArgSecrets(["PASSWORD=hunter2", "TOKEN=t1", "auth=a1", "-e", "KEY=k1", "--env=PASSWORD=p1", "--env=LOG_LEVEL=debug", "1TOKEN=x"]))
      .toEqual([`PASSWORD=${H}`, `TOKEN=${H}`, `auth=${H}`, "-e", `KEY=${H}`, `--env=PASSWORD=${H}`, "--env=LOG_LEVEL=debug", "1TOKEN=x"]);
  });
  it("hides a scheme-less login whose password has an @ in it, all of it", () => {
    expect(hideArgSecrets(["user:p@ss@db.example.com", "--dsn=u:a@b@c@h.example:5432"])).toEqual([`${H}@db.example.com`, `--dsn=${H}@h.example:5432`]);
  });
  it("hides a well-known token anywhere in an arg, and keeps names that only contain its prefix", () => {
    expect(hideArgSecrets(["--header", `X-Custom: ${gh}`, `--x=Bearer ${sk}`, `{"a":"${gh}"}`, `a ${gh} b`]))
      .toEqual(["--header", `X-Custom: ${H}`, `--x=Bearer ${H}`, `{"a":"${H}"}`, `a ${H} b`]);
    const kept = ["/opt/sk-learn-datasets-examples", "task-runner-for-everything", "my.sk-abcdefghijklmnopq", "x_ghp_" + "a1".repeat(18)];
    expect(hideArgSecrets(kept)).toEqual(kept);
  });
  it("gives the error-text cleaner the same values, and hiding twice gives the same result", () => {
    const args = ["PASSWORD=hunter2", "--env=TOKEN=tok1", "user:p@ss@db.example.com", `X-Custom: ${gh}`, `--x=Bearer ${sk}`];
    expect(argSecretValues(args)).toEqual(expect.arrayContaining(["hunter2", "tok1", "user:p@ss", "p@ss", gh, sk]));
    expect(argSecretValues(args)).not.toContain("db.example.com");
    expect(argSecretValues(hideArgSecrets(args))).toEqual([]);
    expect(hideArgSecrets(hideArgSecrets(args))).toEqual(hideArgSecrets(args));
  });
});

// #191: a number or true/false under a secret JSON key, the gap #947 left. Author: [automapal-orcie-be]
describe("#191 hideArgSecrets: bare JSON values under a secret key", () => {
  it("hides numbers and true/false, keeps null and plain keys", () => {
    expect(hideArgSecrets([`{"token": 1234, "port": 5432}`, `{"api_key":-9.5e3}`, `{"password":true,"debug":false}`, `{"secret": null}`, `[{"pin_token":0}]`]))
      .toEqual([`{"token": "${H}", "port": 5432}`, `{"api_key":"${H}"}`, `{"password":"${H}","debug":false}`, `{"secret": null}`, `[{"pin_token":"${H}"}]`]);
  });
  it("keeps numbers under plain keys, and a secret key followed by something that is not a number", () => {
    const kept = [`{"port": 1234}`, `{"token": 12ab}`, `{"retries": 3}`];
    expect(hideArgSecrets(kept)).toEqual(kept);
  });
  it("gives the cleaner numbers of 4+ characters, and hiding twice gives the same result", () => {
    const args = [`{"token": 987654, "password": 7, "secret": true}`];
    const v = argSecretValues(args);
    expect(v).toContain("987654");
    for (const x of ["7", "true"]) expect(v).not.toContain(x);
    expect(argSecretValues(hideArgSecrets(args))).toEqual([]);
    expect(hideArgSecrets(hideArgSecrets(args))).toEqual(hideArgSecrets(args));
  });
});

describe("QA-2 on #191 [automapal-orcie-be]: the gaps a second walk found", () => {
  const echoClean = (args: string[]) => argSecretValues(args).filter((x) => x.length >= 4)
    .reduce((t, x) => t.split(x).join("[hidden]"), `failed: ${args.join(" ")}`);
  const both = (args: string[], view: string[], gone: string[]) => {
    expect(hideArgSecrets(args)).toEqual(view);
    expect(hideArgSecrets(view)).toEqual(view); // hiding twice changes nothing
    for (const s of gone) expect(echoClean(args)).not.toContain(s);
  };
  it("dotted and dashed names (helm --set, git -c)", () => {
    both(["--set", "api.key=s3cretD"], ["--set", `api.key=${H}`], ["s3cretD"]);
    both(["--set=api.key=s3cretE"], [`--set=api.key=${H}`], ["s3cretE"]);
    both(["-c", "github.token=s3cretI"], ["-c", `github.token=${H}`], ["s3cretI"]);
    both(["my-api-key=s3cretK"], [`my-api-key=${H}`], ["s3cretK"]);
    expect(hideArgSecrets(["--set", "image.tag=1.2", "AUTHOR=ann"])).toEqual(["--set", "image.tag=1.2", "AUTHOR=ann"]);
  });
  it("a flag or NAME= inside a command line or script in one arg", () => {
    both(["sh", "-c", "cmd --token s3cretInline --verbose"], ["sh", "-c", `cmd --token ${H} --verbose`], ["s3cretInline"]);
    both(["sh", "-c", "run --api-key='a b s3c'; echo ok"], ["sh", "-c", `run --api-key=${H}; echo ok`], ["a b s3c"]);
    both(["X=1\nAPI_KEY=s3cretZ\nY=2"], [`X=1\nAPI_KEY=${H}\nY=2`], ["s3cretZ"]);
    both(["bash", "-c", "export DB_PASSWORD=\"s3 cr\" && go"], ["bash", "-c", `export DB_PASSWORD=${H} && go`], ["s3 cr"]);
    expect(hideArgSecrets(["sh", "-c", "cmd --token --verbose && make build"])).toEqual(["sh", "-c", "cmd --token --verbose && make build"]);
    expect(hideArgSecrets(["TOKEN = shown"])).toEqual(["TOKEN = shown"]); // spaces around "=": prose as often as a setting
  });
  it("JSON arrays under a secret key, and single-quoted dicts", () => {
    both(['{"tokens":["s3cretM", "s3cretN"],"n":["ok"]}'], [`{"tokens":["${H}", "${H}"],"n":["ok"]}`], ["s3cretM", "s3cretN"]);
    both(["{'token': 's3cretR', 'name': 'ok'}"], [`{'token': '${H}', 'name': 'ok'}`], ["s3cretR"]);
  });
  it("a PEM private key's body, BEGIN and END kept", () => {
    const body = `MIIEv${"Q".repeat(40)}\n${"R".repeat(30)}`;
    const pem = `-----BEGIN RSA PRIVATE KEY-----\n${body}\n-----END RSA PRIVATE KEY-----`;
    both([pem], [`-----BEGIN RSA PRIVATE KEY-----\n${H}\n-----END RSA PRIVATE KEY-----`], [body, "R".repeat(30)]);
    expect(hideArgSecrets(["-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----"])).toEqual(["-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----"]);
  });
  it("npm_, hf_, ASIA and xapp- tokens", () => {
    for (const t of ["npm_" + "d1".repeat(18), "hf_" + "e1".repeat(17), "ASIA" + "F".repeat(16), "xapp-1-A" + "1".repeat(20)]) {
      both([t], [H], [t]);
      both(["--x=Bearer " + t], [`--x=Bearer ${H}`], [t]);
    }
  });
});

// #962 follow-up: the error-text cleaner skips values under 4 characters. Author: [automapal-orcie-be]
describe("#962 follow-up: argSecretValues skips short values", () => {
  it("leaves out values of 1 to 3 characters, inline and as a separate arg, while hideArgSecrets still hides them", () => {
    const args = ["the --token flag is required", "--keyboard-layout", "us", "--token", "abc", "API_KEY=k1", "pg://u:pw@h.example/a?x=1"];
    const v = argSecretValues(args);
    for (const x of ["us", "abc", "k1", "u", "pw", "x=1", "1"]) expect(v).not.toContain(x);
    // "flag" and "u:pw" are 4 characters, so they stay: the cut is at 4, as the follow-up asked.
    expect(v).toEqual(expect.arrayContaining(["flag", "u:pw"]));
    expect(v.every((x) => x.length >= 4)).toBe(true);
    expect(hideArgSecrets(["--token", "abc", "API_KEY=k1"])).toEqual(["--token", H, `API_KEY=${H}`]);
  });
  it("keeps values of exactly 4 characters and more", () => {
    expect(argSecretValues(["--token", "abcd", "API_KEY=k123", "the --token flag2 is required"])).toEqual(expect.arrayContaining(["abcd", "k123", "flag2"]));
  });
});
