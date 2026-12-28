// #1601 slice 3 [automapal-orcie-be-3]: the JSON Schema subset the SDK checks a tool's input against before `run` sees it
// (plugin-agent-ports.md §4.3). No dependencies. The keywords below are checked; any other keyword is ignored, so a schema may
// carry `description`, `title`, `examples` and the like for the agent without the check refusing them.
//   type (one or a list), enum, const,
//   string: minLength, maxLength (in code points), pattern (a `u` RegExp),
//   number/integer: minimum, maximum, exclusiveMinimum, exclusiveMaximum,
//   array: items, minItems, maxItems,
//   object: properties, required, additionalProperties (false or a schema).

type Schema = Readonly<Record<string, unknown>>;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isSchema = (v: unknown): v is Schema => isObject(v);

function typeOk(type: string, v: unknown): boolean {
  switch (type) {
    case "object": return isObject(v);
    case "array": return Array.isArray(v);
    case "string": return typeof v === "string";
    case "number": return typeof v === "number" && Number.isFinite(v);
    case "integer": return typeof v === "number" && Number.isInteger(v);
    case "boolean": return typeof v === "boolean";
    case "null": return v === null;
    default: return true;
  }
}

/** JSON values are equal when their canonical JSON is (keys sorted). */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (isObject(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`;
  return JSON.stringify(v) ?? "null";
}

/** Undefined when `value` matches `schema`; otherwise the first problem, e.g. `input.text: longer than 4000`. */
export function checkInput(schema: Schema, value: unknown, at = "input"): string | undefined {
  const type = schema.type;
  if (typeof type === "string" && !typeOk(type, value)) return `${at}: not ${type === "integer" ? "an integer" : `a${/^[aeiou]/.test(type) ? "n" : ""} ${type}`}`;
  if (Array.isArray(type) && !type.some((t) => typeof t !== "string" || typeOk(t, value))) return `${at}: not one of ${type.join(", ")}`;
  if (Array.isArray(schema.enum) && !schema.enum.some((e) => canonical(e) === canonical(value))) return `${at}: not one of the allowed values`;
  if ("const" in schema && canonical(schema.const) !== canonical(value)) return `${at}: not the allowed value`;

  if (typeof value === "string") {
    const chars = [...value].length;
    if (typeof schema.minLength === "number" && chars < schema.minLength) return `${at}: shorter than ${schema.minLength}`;
    if (typeof schema.maxLength === "number" && chars > schema.maxLength) return `${at}: longer than ${schema.maxLength}`;
    if (typeof schema.pattern === "string") {
      let re: RegExp | undefined;
      try { re = new RegExp(schema.pattern, "u"); } catch { re = undefined; }
      if (re !== undefined && !re.test(value)) return `${at}: doesn't match the pattern`;
    }
  }
  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) return `${at}: less than ${schema.minimum}`;
    if (typeof schema.maximum === "number" && value > schema.maximum) return `${at}: more than ${schema.maximum}`;
    if (typeof schema.exclusiveMinimum === "number" && value <= schema.exclusiveMinimum) return `${at}: not more than ${schema.exclusiveMinimum}`;
    if (typeof schema.exclusiveMaximum === "number" && value >= schema.exclusiveMaximum) return `${at}: not less than ${schema.exclusiveMaximum}`;
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) return `${at}: fewer than ${schema.minItems} items`;
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) return `${at}: more than ${schema.maxItems} items`;
    if (isSchema(schema.items)) {
      for (let i = 0; i < value.length; i++) {
        const p = checkInput(schema.items, value[i], `${at}[${i}]`);
        if (p !== undefined) return p;
      }
    }
  }
  if (isObject(value)) {
    if (Array.isArray(schema.required)) {
      for (const k of schema.required) if (typeof k === "string" && !Object.hasOwn(value, k)) return `${at}.${k}: required`;
    }
    const props = isSchema(schema.properties) ? schema.properties : {};
    for (const [k, v] of Object.entries(value)) {
      const sub = Object.hasOwn(props, k) ? props[k] : schema.additionalProperties;
      if (sub === false) return `${at}.${k}: not allowed`;
      if (isSchema(sub)) {
        const p = checkInput(sub, v, `${at}.${k}`);
        if (p !== undefined) return p;
      }
    }
  }
  return undefined;
}
