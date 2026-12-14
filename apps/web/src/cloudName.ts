// D118: the cloud name is public in the address, so the name step starts from a random, readable name that says nothing about
// the owner: word-word-NN, from the word list in the contract. Never built from the owner's name, email or machine; only
// crypto.getRandomValues picks it (never Math.random).
import { checkName, NAME_SUGGEST_ADJECTIVES, NAME_SUGGEST_NOUNS } from "./contract";

/** A uniform random integer in [0, max) from crypto.getRandomValues, by rejection sampling over a 32-bit value. */
export const cryptoRandom = (max: number): number => {
  const a = new Uint32Array(1);
  const limit = Math.floor(0x1_0000_0000 / max) * max;
  do { crypto.getRandomValues(a); } while (a[0]! >= limit);
  return a[0]! % max;
};

/** word-word-NN, for example "sunny-otter-42". Always passes the name rule; `random` is for tests. */
export function suggestCloudName(random: (max: number) => number = cryptoRandom): string {
  for (;;) {
    const name = `${NAME_SUGGEST_ADJECTIVES[random(NAME_SUGGEST_ADJECTIVES.length)]}-${NAME_SUGGEST_NOUNS[random(NAME_SUGGEST_NOUNS.length)]}-${10 + random(90)}`;
    if (checkName(name) === "ok") return name;
  }
}
