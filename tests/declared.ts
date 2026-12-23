// Core refuses a call that applet.json does not declare, so the tests' stand-in for Core does too.
import { readFileSync } from "node:fs";

interface Schema { type?: string | string[]; properties?: Record<string, Schema>; required?: string[]; additionalProperties?: boolean | Schema; items?: Schema; enum?: unknown[]; maxItems?: number; maxLength?: number }
const methods: { name: string; paramsSchema: Schema }[] = JSON.parse(readFileSync("applet.json", "utf8")).methods;
const typeOf = (v: unknown) => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);

function check(at: string, schema: Schema, v: unknown): void {
  const types = schema.type === undefined ? null : [schema.type].flat();
  const type = typeOf(v);
  const refuse = (why: string): never => { throw new Error(`${at}: ${why}, which applet.json does not allow`); };
  if (types && !types.includes(type) && !(types.includes("integer") && Number.isInteger(v))) refuse(`is ${type}`);
  if (schema.enum && !schema.enum.includes(v)) refuse(`is ${JSON.stringify(v)}`);
  if (typeof v === "string" && v.length > (schema.maxLength ?? Infinity)) refuse(`has ${v.length} characters`);
  if (Array.isArray(v)) {
    if (v.length > (schema.maxItems ?? Infinity)) refuse(`has ${v.length} items`);
    if (schema.items) v.forEach((item, i) => check(`${at}[${i}]`, schema.items!, item));
  } else if (type === "object") {
    const given = v as Record<string, unknown>;
    for (const key of schema.required ?? []) if (!(key in given)) refuse(`has no "${key}"`);
    for (const [key, value] of Object.entries(given)) {
      const known = schema.properties?.[key];
      if (known) check(`${at}.${key}`, known, value);
      else if (schema.additionalProperties === false) refuse(`has "${key}"`);
    }
  }
}

/** What a page gives `name`, once it is found to be what applet.json declares. */
export function asDeclared(name: string, params: unknown): any {
  const method = methods.find((m) => m.name === name);
  if (!method) throw new Error(`${name} is not declared in applet.json`);
  const plain = params === undefined ? {} : JSON.parse(JSON.stringify(params));
  check(`${name} params`, method.paramsSchema, plain);
  return plain;
}
