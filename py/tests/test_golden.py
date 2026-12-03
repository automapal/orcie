"""Golden-file conformance for message types generated from proto/ (ARCHITECTURE section 10).

Mirrors packages/contract/test/golden.test.ts: both languages must reach the same outcome.
"""
import json
from pathlib import Path

import pytest
from google.protobuf import json_format

from orcie.v1 import files_pb2, status_pb2

GOLDEN = Path(__file__).resolve().parents[2] / "golden" / "v1"

CHECKED = {
    "StatusBody": status_pb2.StatusBody,
    "UploadResponse": files_pb2.UploadResponse,
}


def cases(kind):
    for type_name, cls in sorted(CHECKED.items()):
        for path in sorted((GOLDEN / type_name / kind).glob("*.json")):
            yield pytest.param(cls, json.loads(path.read_text()), id=f"{type_name}/{kind}/{path.name}")


@pytest.mark.parametrize("cls,data", cases("ok"))
def test_ok_round_trips(cls, data):
    # Request parsing never ignores unknown fields; the default (False) is spelled out here.
    msg = json_format.ParseDict(data, cls(), ignore_unknown_fields=False)
    out = json_format.MessageToDict(msg, always_print_fields_with_no_presence=True)
    assert out == data


@pytest.mark.parametrize("cls,data", cases("bad"))
def test_bad_rejected(cls, data):
    with pytest.raises(json_format.ParseError):
        json_format.ParseDict(data, cls(), ignore_unknown_fields=False)
