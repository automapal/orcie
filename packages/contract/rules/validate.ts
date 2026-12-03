// Applies the generated rules data (gen/rules.ts, from the proto field options) to raw JSON,
// before protobuf decoding. Decoding then rejects unknown fields. Mirrors py/orcie_contract/validate.py.
import { RULES } from "../gen/rules.js";

type Rule = {
  readonly kind: string;
  readonly message?: string;
  readonly repeated?: boolean;
  readonly allowed?: readonly string[];
  readonly pattern?: string;
  readonly min?: number;
  readonly required?: boolean;
};
const TABLE = RULES as unknown as Record<string, Record<string, Rule>>;

/** Returns the list of rule violations; empty means the JSON passes. */
export function validate(typeName: string, value: unknown, path = "$"): string[] {
  const rules = TABLE[typeName];
  if (!rules) return [`${path}: no rules for ${typeName}`];
  if (typeof value !== "object" || value === null || Array.isArray(value)) return [`${path}: not an object`];
  const obj = value as Record<string, unknown>;
  const errors: string[] = [];
  for (const [key, rule] of Object.entries(rules)) {
    const v = obj[key];
    const p = `${path}.${key}`;
    if (v === undefined || v === null) {
      if (rule.required) errors.push(`${p}: required`);
      continue;
    }
    if (rule.repeated) {
      if (!Array.isArray(v)) errors.push(`${p}: not a list`);
      else v.forEach((item, i) => errors.push(...one(rule, item, `${p}[${i}]`)));
    } else errors.push(...one(rule, v, p));
  }
  return errors;
}

function one(rule: Rule, v: unknown, p: string): string[] {
  switch (rule.kind) {
    case "message":
      return validate(rule.message!, v, p);
    case "bool":
      return typeof v === "boolean" ? [] : [`${p}: not a boolean`];
    case "integer":
      if (typeof v !== "number" || !Number.isInteger(v)) return [`${p}: not an integer`];
      return rule.min !== undefined && v < rule.min ? [`${p}: below ${rule.min}`] : [];
    case "string": {
      if (typeof v !== "string") return [`${p}: not a string`];
      if (rule.allowed && !rule.allowed.includes(v)) return [`${p}: value not allowed`];
      if (rule.pattern && !new RegExp(rule.pattern).test(v)) return [`${p}: does not match pattern`];
      return [];
    }
    default:
      return [`${p}: unknown rule kind ${rule.kind}`];
  }
}
