import { createHash } from "node:crypto";
import { dirname, join } from "node:path";

/** #192: a second, isolated Orcie stack for trials and tests. `--stack=<name>` or ORCIE_STACK=<name>. */
export interface StackLayout {
  readonly name: string;
  readonly dataDir: string;
  /** The server's port (the main stack uses 8088). */
  readonly port: number;
  /** The peer port (the main stack uses 7792). */
  readonly peerPort: number;
}

const NAME = /^[a-z][a-z0-9-]{0,19}$/;

/** The stack asked for: the `--stack=<name>` argument, else ORCIE_STACK. `undefined` is the main stack. Throws on a bad name. */
export function stackOf(env: Record<string, string | undefined>, argv: readonly string[]): string | undefined {
  const bare = argv.find((x) => x.startsWith("--stack") && !x.startsWith("--stack="));
  if (bare !== undefined) throw new Error(`${bare} needs the form --stack=<name> (no space); without it this would run on the main Orcie`);
  const a = argv.find((x) => x.startsWith("--stack="));
  const raw = a ? a.slice(8) : env["ORCIE_STACK"];
  if (raw === undefined || raw === "") return undefined;
  if (!NAME.test(raw)) throw new Error(`stack name "${raw}" is not valid: use 1 to 20 lowercase letters, digits or dashes, starting with a letter`);
  if (raw === "main" || raw === "default") throw new Error(`"${raw}" is the main stack: leave --stack out to use it`);
  return raw;
}

/** Where a stack lives: a data folder beside the main one, and a port pair no other stack's default shares (the ports are
 * derived from the name; `setup` still checks they are free). The main stack's 8088 and 7792 are below the range. */
export function stackLayout(name: string, mainDataDir: string): StackLayout {
  const h = createHash("sha256").update(name).digest().readUInt16BE(0);
  const port = 18000 + (h % 1000) * 2;
  return { name, dataDir: join(dirname(mainDataDir), `stack-${name}`), port, peerPort: port + 1 };
}

/** Commands that act on the machine's one login item, update or system install, which belong to the main Orcie: not allowed on a stack.
 * Returns the refusal text, or undefined when the command may run. */
export function stackRefusal(stack: unknown, cmd: string | undefined, flags: readonly string[]): string | undefined {
  if (!stack) return undefined;
  const blocked = ["autostart", "watch", "update"].includes(cmd ?? "") || ((cmd === "setup" || cmd === "uninstall") && flags.includes("--server"));
  return blocked ? `orcie ${cmd} is not available on a --stack: it acts on the main Orcie. Leave --stack out.` : undefined;
}
