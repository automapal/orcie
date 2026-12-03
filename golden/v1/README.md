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

Conformance status: `StatusBody` and `UploadResponse` are checked against generated code in
TypeScript (`packages/contract/test/golden.test.ts`) and Python (`py/tests/test_golden.py`). The
other types are pinned here and become checked as their protos land.

Ids, timestamps and names in these files are made up for the tests.
