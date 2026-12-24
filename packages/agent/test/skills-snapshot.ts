// #855 [automapal-orcie-be]: a test snapshot for the skills copy.
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A snapshot as the server writes it: `skills/<name>/…`, with a hook folder, a .mcp.json and a link planted in one skill. */
export function snapshot(): string {
  const src = mkdtempSync(join(tmpdir(), "snap-"));
  for (const n of ["notes", "pdf-tools"]) {
    mkdirSync(join(src, "skills", n, "ref"), { recursive: true });
    writeFileSync(join(src, "skills", n, "SKILL.md"), `---\nname: ${n}\ndescription: the ${n} skill\n---\nUse ${n} well. MARK-${n}\n`);
    writeFileSync(join(src, "skills", n, "ref", "more.md"), "more");
  }
  mkdirSync(join(src, "skills", "notes", "hooks"));
  writeFileSync(join(src, "skills", "notes", "hooks", "hooks.json"), "{}");
  writeFileSync(join(src, "skills", "notes", "hooks.json"), "{}");
  writeFileSync(join(src, "skills", "notes", ".mcp.json"), "{}");
  symlinkSync("/etc/passwd", join(src, "skills", "notes", "link.md"));
  return src;
}
