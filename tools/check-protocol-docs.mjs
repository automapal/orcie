// The /x/v1 protocol pages document every route (docs/design/byo-agents.md §9.8, test 3). [automapal-orcie-be-3]
// Every path the /x/v1 handler in external-api.ts matches (plus /link) must have a heading of the form
//   ### `POST /x/v1/claim`        (several methods: `GET, POST /x/v1/conversations/:id/messages`)
// in both docs/ops/external-agents-protocol.md and its .zh-CN.md, and the two pages must head the same routes.
// A new route without docs, a page missing one, or a heading for a route the handler no longer has fails.
// Usage: node tools/check-protocol-docs.mjs [handler.ts en.md zh.md]. Exit 1 on a gap.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
export const HANDLER = "packages/server/src/adapters/http/external-api.ts";
export const PAGES = ["docs/ops/external-agents-protocol.md", "docs/ops/external-agents-protocol.zh-CN.md"];

/** A route regex source (`^\/todos\/(td_…)(\/withdraw)?$`) as the paths it matches, parameters as `:id`. */
export function regexPaths(source) {
  let s = source.replace(/^\^/, "").replace(/\$$/, "");
  // Optional literal groups like (\/withdraw)? give a path with and one without.
  const opt = s.match(/\((\\\/[A-Za-z0-9_-]+)\)\?/);
  if (opt) return [...regexPaths(s.replace(opt[0], "")), ...regexPaths(s.replace(opt[0], opt[1]))];
  // Any other group, or a character class run, is a parameter.
  s = s.replace(/\((?:[^()\\]|\\.)*\)/g, ":id").replace(/\\\//g, "/");
  return [s];
}

/** The sorted, unique paths (under /x/v1) the handler source matches. */
export function handlerRoutes(src) {
  const paths = new Set();
  for (const m of src.matchAll(/route === "(\/[^"]*)"/g)) paths.add(m[1]);
  for (const m of src.matchAll(/route\.match\(\/((?:\[(?:[^\]\\\n]|\\.)*\]|[^/\\\n[]|\\.)+)\/\)/g)) for (const p of regexPaths(m[1])) paths.add(p);
  if (/`\$\{EXTERNAL_BASE\}\/link`/.test(src)) paths.add("/link");
  return [...paths].sort();
}

/** The routes a page heads: [{ method, path }] from `### \`GET, POST /x/v1/…\`` headings, parameters as `:id`. */
export function pageRoutes(md) {
  const out = [];
  for (const m of md.matchAll(/^#{2,4} [^\n`]*`((?:GET|POST|PUT|PATCH|DELETE)(?:, ?(?:GET|POST|PUT|PATCH|DELETE))*) \/x\/v1(\/[^`?\s]*)[^`]*`/gm)) {
    const path = m[2].replace(/[:{<]([A-Za-z_]+)[}>]?/g, ":id");
    for (const method of m[1].split(/, ?/)) out.push({ method, path });
  }
  return out;
}

const key = (r) => `${r.method} ${r.path}`;

/** Problems, as readable lines; empty when the pages are complete and agree. */
export function protocolDocGaps(handlerSrc, en, zh) {
  const routes = handlerRoutes(handlerSrc);
  const pages = [["en", pageRoutes(en)], ["zh-CN", pageRoutes(zh)]];
  const gaps = [];
  for (const [name, rs] of pages) {
    const have = new Set(rs.map((r) => r.path));
    for (const p of routes) if (!have.has(p)) gaps.push(`${name}: no heading for /x/v1${p} (the handler matches it)`);
    for (const p of have) if (!routes.includes(p)) gaps.push(`${name}: a heading for /x/v1${p}, which the handler does not match`);
  }
  const [a, b] = pages.map(([, rs]) => new Set(rs.map(key)));
  for (const k of a) if (!b.has(k)) gaps.push(`zh-CN: no heading for ${k} (the English page has one)`);
  for (const k of b) if (!a.has(k)) gaps.push(`en: no heading for ${k} (the zh-CN page has one)`);
  return gaps;
}

function main(argv) {
  const [h, en, zh] = argv.length === 3 ? argv : [HANDLER, ...PAGES].map((f) => `${root}${f}`);
  const gaps = protocolDocGaps(readFileSync(h, "utf8"), readFileSync(en, "utf8"), readFileSync(zh, "utf8"));
  for (const g of gaps) console.error(g);
  if (gaps.length) {
    console.error("document every /x/v1 route in both docs/ops/external-agents-protocol pages (byo-agents §9.8)");
    return 1;
  }
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = main(process.argv.slice(2));
