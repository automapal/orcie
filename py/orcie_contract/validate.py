"""Applies the generated rules data (gen/rules.py, from the proto field options) to raw JSON,
before protobuf decoding. Decoding then rejects unknown fields. Mirrors packages/contract/rules/validate.ts."""
import re

from orcie_contract.gen.rules import RULES


def validate(type_name, value, path="$"):
    """Returns the list of rule violations; empty means the JSON passes."""
    rules = RULES.get(type_name)
    if rules is None:
        return [f"{path}: no rules for {type_name}"]
    if not isinstance(value, dict):
        return [f"{path}: not an object"]
    errors = []
    for key, rule in rules.items():
        v = value.get(key)
        p = f"{path}.{key}"
        if v is None:
            if rule.get("required"):
                errors.append(f"{p}: required")
            continue
        if rule.get("repeated"):
            if not isinstance(v, list):
                errors.append(f"{p}: not a list")
            else:
                for i, item in enumerate(v):
                    errors.extend(_one(rule, item, f"{p}[{i}]"))
        else:
            errors.extend(_one(rule, v, p))
    return errors


def _one(rule, v, p):
    kind = rule["kind"]
    if kind == "message":
        return validate(rule["message"], v, p)
    if kind == "bool":
        return [] if isinstance(v, bool) else [f"{p}: not a boolean"]
    if kind == "integer":
        if isinstance(v, bool) or not isinstance(v, int):
            return [f"{p}: not an integer"]
        return [f"{p}: below {rule['min']}"] if "min" in rule and v < rule["min"] else []
    if kind == "string":
        if not isinstance(v, str):
            return [f"{p}: not a string"]
        if "allowed" in rule and v not in rule["allowed"]:
            return [f"{p}: value not allowed"]
        if "pattern" in rule and not re.fullmatch(rule["pattern"], v):
            return [f"{p}: does not match pattern"]
        return []
    return [f"{p}: unknown rule kind {kind}"]
