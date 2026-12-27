// The Docker runtime reads the host's platform (restart policy on a Mac, paths, ...). A test about Linux, or about Docker Desktop's
// host block, names its platform instead of taking the machine it runs on: 0.1.92 was held because five such tests passed on Linux CI
// and failed on the release Mac. A test about a Mac passes `MAC` itself.
import { hostPlatform, type Platform } from "../src/adapters/platform.js";
export const LINUX: Platform = { ...hostPlatform, os: "linux" };
export const MAC: Platform = { ...hostPlatform, os: "darwin" };
