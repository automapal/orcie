// Golden-file conformance for message types already generated from proto/ (ARCHITECTURE section 10).
// The same files are checked in Python (py/tests/test_golden.py); both must reach the same outcome.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fromJson, toJson, type DescMessage, type JsonValue } from "@bufbuild/protobuf";
import { StatusBodySchema } from "../gen/orcie/v1/status_pb.js";
import { UploadResponseSchema } from "../gen/orcie/v1/files_pb.js";

const GOLDEN = join(import.meta.dirname, "../../../golden/v1");

const CHECKED: Record<string, DescMessage> = {
  StatusBody: StatusBodySchema,
  UploadResponse: UploadResponseSchema,
};

function cases(type: string, kind: "ok" | "bad"): [string, JsonValue][] {
  const dir = join(GOLDEN, type, kind);
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => [f, JSON.parse(readFileSync(join(dir, f), "utf8")) as JsonValue]);
}

for (const [type, schema] of Object.entries(CHECKED)) {
  describe(type, () => {
    for (const [name, json] of cases(type, "ok")) {
      it(`decodes and re-encodes ok/${name} unchanged`, () => {
        // Request parsing never ignores unknown fields; the default (false) is spelled out here.
        const msg = fromJson(schema, json, { ignoreUnknownFields: false });
        expect(toJson(schema, msg, { alwaysEmitImplicit: true })).toEqual(json);
      });
    }
    for (const [name, json] of cases(type, "bad")) {
      it(`rejects bad/${name}`, () => {
        expect(() => fromJson(schema, json, { ignoreUnknownFields: false })).toThrow();
      });
    }
  });
}
