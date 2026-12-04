// Turns a generated proto3 JSON type (all fields optional) into the wire shape the server always sends: every field present
// and read-only. Use it only for messages whose fields are all `required` in the proto rules.
export type Wire<T> = { readonly [K in keyof T]-?: Exclude<T[K], undefined> };
