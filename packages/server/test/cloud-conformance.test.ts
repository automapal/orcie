// D92: the public fake cloud against the shared conformance checks (the real cloud runs the same ones in orcie-cloud's CI).
import { afterAll, beforeAll, describe, it } from "vitest";
import { cloudConformance, type CloudUnderTest } from "../../contract/test/cloud-conformance.js";
import { startHttpTestCloud, type HttpTestCloud } from "../src/adapters/test-cloud-http.js";

let fake: HttpTestCloud, cloud: CloudUnderTest;
beforeAll(async () => { fake = await startHttpTestCloud(); cloud = { base: fake.base, root: fake.cloud.cloud.rootPublic }; });
afterAll(async () => { await fake?.close(); });
describe("the public fake cloud meets the conformance checks", () => { for (const c of cloudConformance) it(c.name, () => c.run(cloud)); });
