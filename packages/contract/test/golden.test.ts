// Golden-file conformance (ARCHITECTURE section 10). Every ok file must pass the rules, decode and
// re-encode to the same JSON; every bad file must fail the rules or the decode. The same files are
// checked in Python (py/tests/test_golden.py); both languages must reach the same outcome.
//
// proto3 JSON has no explicit null; ok files leave a field with no value out, so they round-trip exactly.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fromJson, toJson, type DescMessage, type JsonValue } from "@bufbuild/protobuf";
import { StatusBodySchema } from "../gen/orcie/v1/status_pb.js";
import { UploadResponseSchema } from "../gen/orcie/v1/files_pb.js";
import { SessionBodySchema, TooManyAttemptsSchema } from "../gen/orcie/v1/session_pb.js";
import {
  TwoFactorConfirmBodySchema, TwoFactorConfirmRequestSchema, TwoFactorEnrollBodySchema, TwoFactorRefusalSchema, TwoFactorStatusSchema, TwoFactorVerifyRequestSchema,
} from "../gen/orcie/v1/twofa_pb.js";
import {
  AuthMethodsSchema, GoogleSettingsSchema, GoogleSettingsUpdateSchema, PeopleRefusalSchema, PersonPatchSchema, PersonViewSchema, SessionViewSchema, SigninOutcomeSchema,
} from "../gen/orcie/v1/people_pb.js";
import { ToolDecisionSchema, VaultEntryCreateSchema, VaultEntryUpdateSchema, VaultEntryViewSchema, VaultGrantsSchema, VaultRefusalSchema } from "../gen/orcie/v1/vault_pb.js";
import { ConversationViewSchema, PostMessageBodySchema } from "../gen/orcie/v1/conversations_pb.js";
import { MessageMemberViewSchema, MessageOwnerViewSchema } from "../gen/orcie/v1/messages_pb.js";
import { MemberStreamEventSchema, OwnerStreamEventSchema } from "../gen/orcie/v1/events_pb.js";
import { validate } from "../rules/validate.js";

const GOLDEN = join(import.meta.dirname, "../../../golden/v1");

const SCHEMAS: DescMessage[] = [
  StatusBodySchema, UploadResponseSchema, SessionBodySchema, TooManyAttemptsSchema,
  ConversationViewSchema, PostMessageBodySchema, MessageMemberViewSchema, MessageOwnerViewSchema,
  MemberStreamEventSchema, OwnerStreamEventSchema,
  TwoFactorStatusSchema, TwoFactorEnrollBodySchema, TwoFactorConfirmRequestSchema, TwoFactorConfirmBodySchema,
  TwoFactorVerifyRequestSchema, TwoFactorRefusalSchema,
  PersonViewSchema, PersonPatchSchema, SessionViewSchema, AuthMethodsSchema, GoogleSettingsSchema, GoogleSettingsUpdateSchema,
  SigninOutcomeSchema, PeopleRefusalSchema,
  VaultEntryViewSchema, VaultEntryCreateSchema, VaultEntryUpdateSchema, VaultGrantsSchema, VaultRefusalSchema, ToolDecisionSchema,
];

function cases(type: string, kind: "ok" | "bad"): [string, JsonValue][] {
  const dir = join(GOLDEN, type, kind);
  let files: string[] = [];
  try { files = readdirSync(dir); } catch { return []; }
  return files.filter((f) => f.endsWith(".json")).sort()
    .map((f) => [f, JSON.parse(readFileSync(join(dir, f), "utf8")) as JsonValue]);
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
        expect(toJson(schema, msg, { alwaysEmitImplicit: true })).toEqual(json);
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
