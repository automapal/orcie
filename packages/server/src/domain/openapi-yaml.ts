// #1364 slice 5 (docs/design/agent-skills-mcp.md §10.3): a small, strict YAML reader for OpenAPI files. Author: [automapal-orcie-be-4].
//
// It reads the JSON-like part of YAML that OpenAPI files use: block mappings and sequences, plain, single- and double-quoted
// scalars, `|` and `>` block scalars, and flow `[...]` / `{...}` collections. It refuses everything that can make a small file
// expand or run code: anchors (`&a`), aliases (`*a`), tags (`!x`), merge keys (`<<`), complex keys (`? `), directives (`%`) and
// a second document. No dependency: the server keeps its dependency list short, and a full YAML library would accept aliases
// (billion laughs) that we'd then have to switch off. A refusal says to upload the file as JSON instead.

export class YamlError extends Error {
  constructor(message: string, readonly line: number) {
    super(`YAML line ${line}: ${message} (upload the file as JSON instead)`);
    this.name = "YamlError";
  }
}

const MAX_DEPTH = 64;

interface Line { readonly no: number; readonly indent: number; readonly text: string }

/** Parses one YAML document into plain JSON values (objects, arrays, strings, numbers, booleans, null). */
export function parseYaml(src: string): unknown {
  const raw = src.replace(/^﻿/, "").split(/\r\n|\n|\r/);
  return new YamlReader(raw).document();
}

/** `text` with a trailing comment removed (a `#` at the start or after a space, outside quotes). */
function stripComment(text: string): string {
  let quote: string | undefined;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote) {
      if (quote === '"' && c === "\\") { i++; continue; }
      if (c === quote) {
        if (quote === "'" && text[i + 1] === "'") { i++; continue; }
        quote = undefined;
      }
      continue;
    }
    if (c === "#" && (i === 0 || text[i - 1] === " " || text[i - 1] === "\t")) return text.slice(0, i).trimEnd();
    if ((c === '"' || c === "'") && startsScalar(text, i)) quote = c;
  }
  return text.trimEnd();
}

/** Whether position i starts a scalar: at the start, or after `- `, `: `, `[`, `{` or `,` (spaces between allowed). */
function startsScalar(text: string, i: number): boolean {
  let j = i - 1;
  while (j >= 0 && text[j] === " ") j--;
  if (j < 0) return true;
  const p = text[j]!;
  if (p === "[" || p === "{" || p === ",") return true;
  return (p === ":" || p === "-") && j < i - 1;
}

class YamlReader {
  private i = 0;
  constructor(private readonly raw: readonly string[]) {}

  document(): unknown {
    let first = this.peek();
    if (first && first.indent === 0 && /^---(\s|$)/.test(first.text)) {
      if (first.text.slice(3).trim() !== "") throw new YamlError("content after `---` isn't supported", first.no);
      this.i = first.no; first = this.peek();
    }
    if (!first) return null;
    const value = this.node(first.indent, 0);
    const rest = this.peek();
    if (rest) {
      if (/^(---|\.\.\.)(\s|$)/.test(rest.text) && rest.indent === 0) throw new YamlError("more than one document isn't supported", rest.no);
      throw new YamlError("unexpected indentation", rest.no);
    }
    return value;
  }

  /** The next line that holds content (comments and blank lines skipped), without consuming it. */
  private peek(): Line | undefined {
    for (let k = this.i; k < this.raw.length; k++) {
      const line = this.raw[k]!;
      const indentMatch = /^[ \t]*/.exec(line)![0];
      const body = line.slice(indentMatch.length);
      if (body === "" || body.startsWith("#")) continue;
      if (indentMatch.includes("\t")) throw new YamlError("tabs in indentation aren't allowed", k + 1);
      if (body.startsWith("%")) throw new YamlError("directives aren't supported", k + 1);
      this.i = k;
      return { no: k + 1, indent: indentMatch.length, text: stripComment(body) };
    }
    this.i = this.raw.length;
    return undefined;
  }

  private node(indent: number, depth: number): unknown {
    if (depth > MAX_DEPTH) throw new YamlError(`nested deeper than ${MAX_DEPTH} levels`, this.i + 1);
    const line = this.peek()!;
    if (isSeqItem(line.text)) return this.seq(line.indent, depth);
    if (keyOf(line) !== undefined) return this.map(line.indent, depth, line);
    // A lone scalar or flow value.
    this.i = line.no;
    return this.inlineValue(line.text, line, indent - 1, depth);
  }

  /** A block sequence at `indent`; `first` is an item that shares its line with a parent `- `. */
  private seq(indent: number, depth: number, first?: Line): unknown[] {
    if (depth > MAX_DEPTH) throw new YamlError(`nested deeper than ${MAX_DEPTH} levels`, this.i + 1);
    const out: unknown[] = [];
    for (let line = first ?? this.peek(); line && line.indent === indent && isSeqItem(line.text); line = this.peek()) {
      const rest = line.text.slice(1);
      const pad = /^ */.exec(rest)![0].length;
      const item = rest.slice(pad);
      if (item === "") {
        this.i = line.no;
        const next = this.peek();
        out.push(next && next.indent > indent ? this.node(next.indent, depth + 1) : null);
        continue;
      }
      const inner: Line = { no: line.no, indent: indent + 1 + pad, text: item };
      if (isSeqItem(item)) { out.push(this.seq(inner.indent, depth + 1, inner)); continue; }
      if (keyOf(inner) !== undefined) { out.push(this.map(inner.indent, depth + 1, inner)); continue; }
      this.i = line.no;
      out.push(this.inlineValue(item, line, indent, depth + 1));
    }
    return out;
  }

  private map(indent: number, depth: number, first?: Line): Record<string, unknown> {
    if (depth > MAX_DEPTH) throw new YamlError(`nested deeper than ${MAX_DEPTH} levels`, this.i + 1);
    const out: Record<string, unknown> = {};
    let line: Line | undefined = first;
    while (line && line.indent === indent && !isSeqItem(line.text)) {
      const key = keyOf(line);
      if (key === undefined) throw new YamlError("expected `key: value`", line.no);
      if (key.key === "<<") throw new YamlError("merge keys (`<<`) aren't supported", line.no);
      if (Object.prototype.hasOwnProperty.call(out, key.key)) throw new YamlError(`duplicate key "${key.key}"`, line.no);
      const rest = key.rest;
      this.i = line.no;
      let value: unknown;
      if (rest === "") {
        const next = this.peek();
        if (next && next.indent > indent) value = this.node(next.indent, depth + 1);
        else if (next && next.indent === indent && isSeqItem(next.text)) value = this.seq(indent, depth + 1);
        else value = null;
      } else {
        value = this.inlineValue(rest, line, indent, depth + 1);
      }
      Object.defineProperty(out, key.key, { value, enumerable: true, writable: true, configurable: true });
      line = this.peek();
    }
    if (line && line.indent > indent) throw new YamlError("unexpected indentation", line.no);
    return out;
  }

  /** A value that starts on a line already consumed (`this.i` points at it): scalar, flow, or block scalar. */
  private inlineValue(text: string, line: Line, parentIndent: number, depth: number): unknown {
    const c = text[0]!;
    if (c === "&") throw new YamlError("anchors (`&`) aren't supported", line.no);
    if (c === "*") throw new YamlError("aliases (`*`) aren't supported", line.no);
    if (c === "!") throw new YamlError("tags (`!`) aren't supported", line.no);
    if (c === "?" && (text.length === 1 || text[1] === " ")) throw new YamlError("complex keys (`? `) aren't supported", line.no);
    if (c === "|" || c === ">") { this.i = line.no; return this.blockScalar(text, line, parentIndent); }
    if (c === "[" || c === "{") {
      let flow = text;
      this.i = line.no;
      while (!flowClosed(flow)) {
        const next = this.peek();
        if (!next) throw new YamlError("unclosed `[` or `{`", line.no);
        flow += " " + next.text;
        this.i = next.no;
      }
      const p = new FlowReader(flow, line.no, depth);
      const value = p.value();
      p.end();
      return value;
    }
    if (c === '"' || c === "'") {
      const [value, used] = quoted(text, 0, line.no);
      if (text.slice(used).trim() !== "") throw new YamlError("text after a quoted string", line.no);
      this.i = line.no;
      return value;
    }
    // A plain scalar, maybe continued on more-indented lines.
    this.i = line.no;
    let s = text;
    for (let next = this.peek(); next && next.indent > parentIndent && keyOf(next) === undefined && !isSeqItem(next.text); next = this.peek()) {
      s += " " + next.text;
      this.i = next.no;
    }
    return s !== text ? s : plain(s);
  }

  private blockScalar(header: string, line: Line, parentIndent: number): string {
    const m = /^([|>])([-+]?)([1-9]?)([-+]?)$/.exec(header.trim());
    if (!m || (m[2] && m[4])) throw new YamlError("bad block scalar header", line.no);
    const folded = m[1] === ">";
    const chomp = m[2] || m[4];
    const lines: string[] = [];
    let contentIndent = m[3] ? Math.max(parentIndent, 0) + Number(m[3]) : -1;
    let k = line.no;
    for (; k < this.raw.length; k++) {
      const l = this.raw[k]!;
      const ind = /^ */.exec(l)![0].length;
      if (l.trim() === "") { lines.push(""); continue; }
      if (contentIndent < 0) {
        if (ind <= parentIndent) break;
        contentIndent = ind;
      }
      if (ind < contentIndent) break;
      lines.push(l.slice(contentIndent));
    }
    // Trailing blank lines belong to chomping, and lines past the scalar go back to the reader.
    let end = lines.length;
    while (end > 0 && lines[end - 1] === "") end--;
    const trailing = lines.length - end;
    this.i = k;
    const body = lines.slice(0, end);
    let text: string;
    if (folded) {
      // Folding: a line break between two plain lines becomes a space, each blank line becomes one "\n", and lines
      // indented further than the block keep their breaks.
      text = body[0] ?? "";
      let lastText = text;
      for (let j = 1; j < body.length; j++) {
        const cur = body[j]!;
        const prev = body[j - 1]!;
        if (cur === "") { text += "\n"; continue; }
        if (prev === "") text += (cur.startsWith(" ") || lastText.startsWith(" ") ? "\n" : "") + cur;
        else text += (cur.startsWith(" ") || prev.startsWith(" ") ? "\n" : " ") + cur;
        lastText = cur;
      }
    } else {
      text = body.join("\n");
    }
    if (body.length === 0) return chomp === "+" ? "\n".repeat(trailing) : "";
    if (chomp === "-") return text;
    if (chomp === "+") return text + "\n" + "\n".repeat(trailing);
    return text + "\n";
  }
}

function isSeqItem(text: string): boolean {
  return text === "-" || text.startsWith("- ");
}

/** The key of a `key: value` line, or undefined if the line isn't one. */
function keyOf(line: Line): { key: string; rest: string } | undefined {
  const t = line.text;
  if (t[0] === '"' || t[0] === "'") {
    let parsed: [string, number];
    try { parsed = quoted(t, 0, line.no); } catch { return undefined; }
    const after = t.slice(parsed[1]);
    const m = /^\s*:(\s+|$)/.exec(after);
    if (!m) return undefined;
    return { key: parsed[0], rest: after.slice(m[0].length) };
  }
  if ("[{|>&*!%@`".includes(t[0]!) || isSeqItem(t)) return undefined;
  if (t.startsWith("? ")) throw new YamlError("complex keys (`? `) aren't supported", line.no);
  const m = /^([^#]*?)\s*:(\s+|$)/.exec(t);
  if (!m || m[1] === "") return undefined;
  return { key: m[1]!, rest: t.slice(m[0].length) };
}

/** A plain scalar's value, typed the way JSON would read it (YAML 1.2 core schema). */
function plain(s: string): unknown {
  const t = s.trim();
  if (t === "" || t === "~" || t === "null" || t === "Null" || t === "NULL") return null;
  if (t === "true" || t === "True" || t === "TRUE") return true;
  if (t === "false" || t === "False" || t === "FALSE") return false;
  if (/^[-+]?[0-9]+$/.test(t)) { const n = Number(t); return Number.isSafeInteger(n) ? n : t; }
  if (/^[-+]?(\.[0-9]+|[0-9]+(\.[0-9]*)?)([eE][-+]?[0-9]+)?$/.test(t)) return Number(t);
  return t;
}

const ESCAPES: Record<string, string> = { "0": "\0", a: "\x07", b: "\b", t: "\t", "\t": "\t", n: "\n", v: "\v", f: "\f", r: "\r", e: "\x1b", " ": " ", '"': '"', "/": "/", "\\": "\\", N: "\x85", _: "\xa0", L: " ", P: " " };

/** A quoted string starting at `from`: its value and the index after the closing quote. */
function quoted(text: string, from: number, lineNo: number): [string, number] {
  const q = text[from]!;
  let out = "";
  for (let i = from + 1; i < text.length; i++) {
    const c = text[i]!;
    if (q === "'") {
      if (c === "'") {
        if (text[i + 1] === "'") { out += "'"; i++; continue; }
        return [out, i + 1];
      }
      out += c;
      continue;
    }
    if (c === '"') return [out, i + 1];
    if (c !== "\\") { out += c; continue; }
    const e = text[i + 1];
    if (e === undefined) break;
    const hex = e === "x" ? 2 : e === "u" ? 4 : e === "U" ? 8 : 0;
    if (hex) {
      const h = text.slice(i + 2, i + 2 + hex);
      if (!new RegExp(`^[0-9a-fA-F]{${hex}}$`).test(h)) throw new YamlError("bad escape in a quoted string", lineNo);
      const cp = parseInt(h, 16);
      if (cp > 0x10ffff) throw new YamlError("bad escape in a quoted string", lineNo);
      out += String.fromCodePoint(cp);
      i += 1 + hex;
      continue;
    }
    const v = ESCAPES[e];
    if (v === undefined) throw new YamlError(`unknown escape \\${e}`, lineNo);
    out += v;
    i++;
  }
  throw new YamlError("a quoted string isn't closed on its line (multi-line quoted strings aren't supported)", lineNo);
}

/** Whether every `[`/`{` in a flow value (outside quotes) is closed. */
function flowClosed(s: string): boolean {
  let open = 0;
  let quote: string | undefined;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quote) {
      if (quote === '"' && c === "\\") { i++; continue; }
      if (c === quote) { if (quote === "'" && s[i + 1] === "'") { i++; continue; } quote = undefined; }
      continue;
    }
    if (c === '"' || c === "'") quote = c;
    else if (c === "[" || c === "{") open++;
    else if (c === "]" || c === "}") open--;
  }
  return open <= 0;
}

class FlowReader {
  private p = 0;
  constructor(private readonly s: string, private readonly lineNo: number, private readonly depth: number) {}

  private ws(): void { while (this.p < this.s.length && /\s/.test(this.s[this.p]!)) this.p++; }
  private fail(msg: string): never { throw new YamlError(msg, this.lineNo); }

  end(): void {
    this.ws();
    if (this.p < this.s.length) this.fail("text after a `]` or `}`");
  }

  value(depth = this.depth): unknown {
    if (depth > MAX_DEPTH) this.fail(`nested deeper than ${MAX_DEPTH} levels`);
    this.ws();
    const c = this.s[this.p];
    if (c === undefined) this.fail("missing value");
    if (c === "&") this.fail("anchors (`&`) aren't supported");
    if (c === "*") this.fail("aliases (`*`) aren't supported");
    if (c === "!") this.fail("tags (`!`) aren't supported");
    if (c === "[") {
      this.p++;
      const out: unknown[] = [];
      for (;;) {
        this.ws();
        if (this.s[this.p] === "]") { this.p++; return out; }
        out.push(this.value(depth + 1));
        this.ws();
        if (this.s[this.p] === ",") { this.p++; continue; }
        if (this.s[this.p] === "]") { this.p++; return out; }
        this.fail("expected `,` or `]`");
      }
    }
    if (c === "{") {
      this.p++;
      const out: Record<string, unknown> = {};
      for (;;) {
        this.ws();
        if (this.s[this.p] === "}") { this.p++; return out; }
        const key = this.scalar(true);
        if (typeof key !== "string" && typeof key !== "number" && typeof key !== "boolean") this.fail("a flow mapping key must be a scalar");
        const k = String(key);
        if (k === "<<") this.fail("merge keys (`<<`) aren't supported");
        if (Object.prototype.hasOwnProperty.call(out, k)) this.fail(`duplicate key "${k}"`);
        this.ws();
        let v: unknown = null;
        if (this.s[this.p] === ":") { this.p++; this.ws(); if (this.s[this.p] !== "," && this.s[this.p] !== "}") v = this.value(depth + 1); }
        Object.defineProperty(out, k, { value: v, enumerable: true, writable: true, configurable: true });
        this.ws();
        if (this.s[this.p] === ",") { this.p++; continue; }
        if (this.s[this.p] === "}") { this.p++; return out; }
        this.fail("expected `,` or `}`");
      }
    }
    return this.scalar(false);
  }

  private scalar(isKey: boolean): unknown {
    this.ws();
    const c = this.s[this.p];
    if (c === '"' || c === "'") {
      const [v, end] = quoted(this.s, this.p, this.lineNo);
      this.p = end;
      return v;
    }
    if (c === "&" || c === "*" || c === "!") this.fail("anchors, aliases and tags aren't supported");
    const start = this.p;
    while (this.p < this.s.length) {
      const ch = this.s[this.p]!;
      if (ch === "," || ch === "]" || ch === "}" || ch === "[" || ch === "{") break;
      if (ch === ":" && (isKey || /[\s,\]}]/.test(this.s[this.p + 1] ?? " "))) {
        if (isKey) break;
        if (/[\s,\]}]/.test(this.s[this.p + 1] ?? " ")) break;
      }
      if (ch === "#" && /\s/.test(this.s[this.p - 1] ?? "")) this.fail("comments inside `[...]` or `{...}` aren't supported");
      this.p++;
    }
    const t = this.s.slice(start, this.p).trim();
    return isKey ? t : plain(t);
  }
}
