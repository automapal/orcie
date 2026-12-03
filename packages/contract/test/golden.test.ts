// Golden-file conformance (ARCHITECTURE section 10). Every ok file must pass the rules, decode and
// re-encode to the same JSON; every bad file must fail the rules or the decode. The same files are
// checked in Python (py/tests/test_golden.py); both languages must reach the same outcome.
//
// proto3 JSON has no explicit null: a null optional field decodes as absent and is written back
// absent, so `null` values are dropped from the expected JSON before comparing.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fromJson, toJson, type DescMessage, type JsonValue } from "@bufbuild/protobuf";
import { StatusBodySchema } from "../gen/orcie/v1/status_pb.js";
import { UploadResponseSchema } from "../gen/orcie/v1/files_pb.js";
import { SessionBodySchema, TooManyAttemptsSchema } from "../gen/orcie/v1/session_pb.js";
import { ConversationViewSchema, PostMessageBodySchema } from "../gen/orcie/v1/conversations_pb.js";
import { MessageMemberViewSchema, MessageOwnerViewSchema } from "../gen/orcie/v1/messages_pb.js";
import { MemberStreamEventSchema, OwnerStreamEventSchema } from "../gen/orcie/v1/events_pb.js";
import { validate } from "../rules/validate.js";

const GOLDEN = join(import.meta.dirname, "../../../golden/v1");

const SCHEMAS: DescMessage[] = [
  StatusBodySchema, UploadResponseSchema, SessionBodySchema, TooManyAttemptsSchema,
  ConversationViewSchema, PostMessageBodySchema, MessageMemberViewSchema, MessageOwnerViewSchema,
  MemberStreamEventSchema, OwnerStreamEventSchema,
];

function cases(type: string, kind: "ok" | "bad"): [string, JsonValue][] {
  const dir = join(GOLDEN, type, kind);
  let files: string[] = [];
  try { files = readdirSync(dir); } catch { return []; }
  return files.filter((f) => f.endsWith(".json")).sort()
    .map((f) => [f, JSON.parse(readFileSync(join(dir, f), "utf8")) as JsonValue]);
}

function dropNulls(v: JsonValue): JsonValue {
  if (Array.isArray(v)) return v.map(dropNulls);
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null).map(([k, x]) => [k, dropNulls(x)]));
  }
  return v;
}

it("every golden type has a schema", () => {
  const dirs = readdirSync(GOLDEN, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  expect(dirs).toEqual(SCHEMAS.map((s) => s.name).sort());
});

for (const schema of SCHEMAS) {
  describe(schema.name, () => {
    for (const [name, json] of cases(schema.name, "ok")) {
      it(`ok/${name}: passes the rules and round-trips`, () => {
        expect(validate(schema.typeName, json)).toEqual([]);
        // Parsing never ignores unknown fields; the default (false) is spelled out here.
        const msg = fromJson(schema, json, { ignoreUnknownFields: false });
        expect(toJson(schema, msg, { alwaysEmitImplicit: true })).toEqual(dropNulls(json));
      });
    }
    for (const [name, json] of cases(schema.name, "bad")) {
      it(`bad/${name}: rejected`, () => {
        let rejected = validate(schema.typeName, json).length > 0;
        if (!rejected) {
          try { fromJson(schema, json, { ignoreUnknownFields: false }); } catch { rejected = true; }
        }
        expect(rejected).toBe(true);
      });
    }
  });
}
