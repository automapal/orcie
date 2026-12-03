# Golden wire files (ARCHITECTURE section 10, D18)

These files pin the exact JSON on the wire. They were written from the hand-written TypeScript
contract (`packages/contract/src`) before any of it is generated from `proto/`, so swapping in
generated code cannot change a rule silently.

Layout: `<MessageType>/ok/*.json` must decode and re-encode to the same JSON in every language;
`<MessageType>/bad/*.json` must be rejected in every language with the same outcome.

Type names follow the proto messages planned in section 10. `MessageMemberView` and
`MemberStreamEvent` are what members and viewers receive; `MessageOwnerView` and
`OwnerStreamEvent` are owner-only. A member payload carrying an owner-only field (`tainted`,
`workLog`, another sender's `clientMessageId`, an owner-only notice code) is a bad case.

Conformance: every type here is checked in TypeScript (`packages/contract/test/golden.test.ts`) and
Python (`py/tests/test_golden.py`). An ok file must pass the rules data generated from the proto
field options and round-trip through the generated code; a bad file must fail one of the two.

Two wire details follow from proto3 JSON and differ from the hand-written types:
- there is no explicit `null`: a field with no value is left out (`lastMessageAt`, `lastReplyAt`),
  and every client treats a missing field the same as `null`. Ok files never contain `null`;
- repeated fields are always written, so owner views always carry `workLog` (`[]` when empty),
  as members' views always carry `attachments`.

Ids, timestamps and names in these files are made up for the tests.
