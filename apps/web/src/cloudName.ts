// Owner's small-UX item (commander): the cloud name is public in the address, so the name step starts from a random,
// readable name that says nothing about the owner: word-word-NN. Never built from the owner's name, email or machine;
// only the browser's random numbers pick it.
import { checkName } from "./contract";

// Plain, neutral words, all a-z, 3 to 7 letters, so word-word-NN stays within the name rule (3 to 32, a-z 0-9 -).
export const NAME_ADJECTIVES = [
  "amber", "brave", "bright", "calm", "clever", "cosy", "crisp", "eager", "fair", "gentle", "golden", "happy", "honest", "jolly",
  "keen", "kind", "lively", "lucky", "mellow", "merry", "mighty", "misty", "nimble", "noble", "plucky", "polite", "proud", "quick",
  "quiet", "rapid", "ready", "rosy", "silver", "sleek", "smart", "snug", "steady", "sunny", "swift", "tidy", "witty", "zesty",
] as const;
export const NAME_NOUNS = [
  "acorn", "badger", "beacon", "birch", "brook", "canyon", "cedar", "comet", "coral", "falcon", "fern", "fjord", "garden", "harbor",
  "heron", "island", "lagoon", "lantern", "maple", "meadow", "meteor", "otter", "owl", "panda", "pebble", "pine", "planet", "puffin",
  "quartz", "raven", "reef", "river", "robin", "sparrow", "summit", "thistle", "tiger", "tulip", "valley", "walrus", "willow", "zebra",
] as const;

/** A uniform random integer in [0, n) from the browser's crypto (no modulo bias for these small n). */
function pick(n: number, random: (max: number) => number): number { return random(n); }
const cryptoRandom = (max: number): number => {
  const a = new Uint32Array(1);
  const limit = Math.floor(0x1_0000_0000 / max) * max;
  do { crypto.getRandomValues(a); } while (a[0]! >= limit);
  return a[0]! % max;
};

/** word-word-NN, for example "sunny-otter-42". Always passes the name rule; `random` is for tests. */
export function suggestCloudName(random: (max: number) => number = cryptoRandom): string {
  for (;;) {
    const name = `${NAME_ADJECTIVES[pick(NAME_ADJECTIVES.length, random)]}-${NAME_NOUNS[pick(NAME_NOUNS.length, random)]}-${10 + pick(90, random)}`;
    if (checkName(name) === "ok") return name;
  }
}
