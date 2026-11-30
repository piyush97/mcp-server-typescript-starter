/**
 * Convert a JSON value to TypeScript declarations.
 *
 * Handles:
 * - string, number, boolean, null → literal types or primitives
 * - objects → `interface` declarations, nested objects get their own interface
 * - arrays → T[] or (A | B)[]; object items are merged into one interface,
 *   keys missing from some items become optional
 * - keys that aren't identifiers are quoted, type names are sanitized
 *
 * The output always type-checks.
 */
type Ctx = { interfaces: string[]; used: Set<string> };

export function jsonToTypeScript(json: unknown, name = "Root"): string {
  const ctx: Ctx = { interfaces: [], used: new Set() };
  const rootName = toTypeName(name);
  const main = inferType(json, Array.isArray(json) ? `${rootName}_Item` : rootName, ctx);
  const decls = [...ctx.interfaces];
  if (main !== rootName) decls.push(`type ${rootName} = ${main};`);
  return decls.join("\n\n") + "\n";
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function inferType(value: unknown, name: string, ctx: Ctx): string {
  if (value === null) return "null";
  if (typeof value === "string") return inferStringLiteral(value);
  if (typeof value === "number") return "number";
  if (typeof value === "boolean") return "boolean";
  if (Array.isArray(value)) {
    if (value.length === 0) return "unknown[]";
    const types = unionOf(value, name, ctx);
    return types.length === 1 ? `${types[0]}[]` : `(${types.join(" | ")})[]`;
  }
  if (isObject(value)) return objectType([value], name, ctx);
  return "unknown";
}

/** Distinct types for a set of sample values; all object samples share one interface. */
function unionOf(values: unknown[], name: string, ctx: Ctx): string[] {
  const types = new Set(values.filter((v) => !isObject(v)).map((v) => inferType(v, name, ctx)));
  const objects = values.filter(isObject);
  if (objects.length) types.add(objectType(objects, name, ctx));
  return [...types];
}

function objectType(samples: Record<string, unknown>[], name: string, ctx: Ctx): string {
  const keys = [...new Set(samples.flatMap((s) => Object.keys(s)))];
  if (keys.length === 0) return "Record<string, never>";

  let typeName = name;
  for (let i = 2; ctx.used.has(typeName); i++) typeName = `${name}${i}`;
  ctx.used.add(typeName);

  const lines = keys.map((key) => {
    const present = samples.filter((s) => s[key] !== undefined).map((s) => s[key]);
    const optional = present.length < samples.length || present.every((v) => v === null);
    const type = unionOf(present, `${typeName}_${toTypeName(key)}`, ctx).join(" | ");
    const field = /^[A-Za-z_$][\w$]*$/.test(key) ? key : JSON.stringify(key);
    return `  ${field}${optional ? "?" : ""}: ${type};`;
  });

  ctx.interfaces.push(`interface ${typeName} {\n${lines.join("\n")}\n}`);
  return typeName;
}

function inferStringLiteral(s: string): string {
  // Short identifier-like strings become literal types, everything else is string
  if (/^[a-zA-Z0-9._-]+$/.test(s) && s.length < 20) return JSON.stringify(s);
  return "string";
}

/** "my-key" → "MyKey", "2nd" → "_2nd"; keeps output identifiers valid. */
function toTypeName(s: string): string {
  const pascal = s
    .split(/[^A-Za-z0-9_$]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");
  if (!pascal) return "Type";
  return /^[0-9]/.test(pascal) ? `_${pascal}` : pascal;
}
