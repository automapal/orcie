// PR 136 / #480 [automapal-orcie-fe-2]: a name that already says its tag ("HR" the HR agent, "Owner" the owner) needs no
// tag beside it; "HR HR" and "owner Owner" read as a mistake (UI review 2).
/** True when `name` is `word`, ignoring case and outer spaces. */
export function sameWord(name: string, word: string): boolean {
  return name.trim().toLocaleLowerCase() === word.trim().toLocaleLowerCase();
}
