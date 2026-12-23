// D140 / #189: what counts as a hard-coded UI word, shared by the converted-components guard (d140-i18n) and the
// new-files guard (d189-guard-new-files). [automapal-orcie-fe-4]
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

export const WEB_ROOT = join(__dirname, "../..");
const ATTRS = new Set(["aria-label", "title", "placeholder", "alt", "label"]);
// Names that are the same in every language: the product, the company, HR (the agent's name), and keyboard keys.
const BRAND = new Set(["Orcie", "Automapal", "HR", "Ctrl", "K", "Shift", "Enter"]);
const wordy = (s: string) => /\p{L}/u.test(s) && !BRAND.has(s.trim());

const parse = (file: string) =>
  ts.createSourceFile(file, readFileSync(join(WEB_ROOT, file), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

/** The hard-coded word at this node, if any: JSX text, a literal UI attribute, or a literal in a JSX expression. */
function wordAt(n: ts.Node, src: ts.SourceFile): string | undefined {
  if (ts.isJsxText(n) && wordy(n.text)) return n.text.trim();
  if (ts.isJsxAttribute(n) && ATTRS.has(n.name.getText(src)) && n.initializer && ts.isStringLiteral(n.initializer) && wordy(n.initializer.text)) return `${n.name.getText(src)}="${n.initializer.text}"`;
  if (ts.isJsxExpression(n) && n.expression && (ts.isStringLiteral(n.expression) || ts.isNoSubstitutionTemplateLiteral(n.expression)) && wordy(n.expression.text)) return n.expression.text;
  return undefined;
}

/** Hard-coded words inside the named function declarations `fns` of `file` (relative to apps/web). */
export function wordsIn(file: string, fns: readonly string[]): string[] {
  const src = parse(file);
  const found: string[] = [];
  const visit = (n: ts.Node, inside: boolean) => {
    const on = inside || !!(ts.isFunctionDeclaration(n) && n.name && fns.includes(n.name.text));
    const w = on ? wordAt(n, src) : undefined;
    if (w !== undefined) found.push(w);
    n.forEachChild((c) => visit(c, on));
  };
  visit(src, false);
  return found;
}

/** The name of a function a top-level statement or a nested one declares: `function X`, `const X = () =>`, `const X = memo(...)`. */
function declaredName(n: ts.Node): string | undefined {
  if (ts.isFunctionDeclaration(n) && n.name) return n.name.text;
  if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) {
    const i = n.initializer;
    if (ts.isArrowFunction(i) || ts.isFunctionExpression(i)) return n.name.text;
    if (ts.isCallExpression(i) && i.arguments.some((a) => ts.isArrowFunction(a) || ts.isFunctionExpression(a))) return n.name.text;
  }
  return undefined;
}

/** Every hard-coded word in `file`, with the named functions it sits in, outermost first (empty outside any). */
export function wordsWithOwners(file: string): { word: string; owners: string[] }[] {
  const src = parse(file);
  const out: { word: string; owners: string[] }[] = [];
  const visit = (n: ts.Node, owners: string[]) => {
    const name = declaredName(n);
    const own = name ? [...owners, name] : owners;
    const w = wordAt(n, src);
    if (w !== undefined) out.push({ word: w, owners: own });
    n.forEachChild((c) => visit(c, own));
  };
  visit(src, []);
  return out;
}
