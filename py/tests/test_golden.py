"""Golden-file conformance (ARCHITECTURE section 10). Mirrors packages/contract/test/golden.test.ts:
ok files pass the rules, decode and re-encode unchanged (null values dropped, since proto3 JSON has
no explicit null); bad files fail the rules or the decode. Both languages must agree."""
import json
from pathlib import Path

import pytest
from google.protobuf import json_format

from orcie.v1 import conversations_pb2, events_pb2, files_pb2, messages_pb2, session_pb2, status_pb2
from orcie_contract.validate import validate

GOLDEN = Path(__file__).resolve().parents[2] / "golden" / "v1"

CLASSES = [
    status_pb2.StatusBody, files_pb2.UploadResponse, session_pb2.SessionBody, session_pb2.TooManyAttempts,
    conversations_pb2.ConversationView, conversations_pb2.PostMessageBody,
    messages_pb2.MessageMemberView, messages_pb2.MessageOwnerView,
    events_pb2.MemberStreamEvent, events_pb2.OwnerStreamEvent,
]


def drop_nulls(v):
    if isinstance(v, list):
        return [drop_nulls(x) for x in v]
    if isinstance(v, dict):
        return {k: drop_nulls(x) for k, x in v.items() if x is not None}
    return v


def cases(kind):
    for cls in CLASSES:
        name = cls.DESCRIPTOR.name
        for path in sorted((GOLDEN / name / kind).glob("*.json")):
            yield pytest.param(cls, json.loads(path.read_text()), id=f"{name}/{kind}/{path.name}")


def test_every_golden_type_has_a_class():
    dirs = sorted(p.name for p in GOLDEN.iterdir() if p.is_dir())
    assert dirs == sorted(c.DESCRIPTOR.name for c in CLASSES)


@pytest.mark.parametrize("cls,data", cases("ok"))
def test_ok(cls, data):
    assert validate(cls.DESCRIPTOR.full_name, data) == []
    msg = json_format.ParseDict(data, cls(), ignore_unknown_fields=False)
    assert json_format.MessageToDict(msg, always_print_fields_with_no_presence=True) == drop_nulls(data)


@pytest.mark.parametrize("cls,data", cases("bad"))
def test_bad(cls, data):
    if validate(cls.DESCRIPTOR.full_name, data):
        return
    with pytest.raises(json_format.ParseError):
        json_format.ParseDict(data, cls(), ignore_unknown_fields=False)
