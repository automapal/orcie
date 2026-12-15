// D121: the detached daily refresh `orcie up` and `orcie status` start: node update-check.js <dataDir>. Writes the cache, prints nothing.
import { npmLatest, readCacheText, writeCache } from "./update-npm.js";
import { parseCache } from "./update.js";

const dataDir = process.argv[2];
if (dataDir) {
  const latest = await npmLatest();
  const prior = parseCache(readCacheText(dataDir));
  // Offline: keep the last answer but mark it checked, so every command doesn't start another refresh today.
  const value = latest ?? prior?.latest;
  if (value) writeCache(dataDir, { checkedAt: Date.now(), latest: value });
}
