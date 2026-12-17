// D140: a translated sentence with pieces of markup in it (a <kbd>, a link, a bold name). The catalog keeps the whole
// sentence, so each language orders its words freely; `{name}` slots are filled with the given React nodes and the rest
// stays plain text (never parsed as HTML). Author: automapal-frontend-dev.
import { Fragment, type ReactNode } from "react";

export function rich(text: string, nodes: Readonly<Record<string, ReactNode>>): ReactNode[] {
  return text.split(/(\{\w+\})/).filter((p) => p !== "").map((p, i) => {
    const m = /^\{(\w+)\}$/.exec(p);
    return m && Object.prototype.hasOwnProperty.call(nodes, m[1]!) ? <Fragment key={i}>{nodes[m[1]!]}</Fragment> : p;
  });
}
