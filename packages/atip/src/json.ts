/**
 * JSON values as the contract's documents hold them, and the JSON Schemas of zod schemas as a command document holds
 * them (spec 9.9.1, 9.9.3): every schema lives in the document's `schemas` and refers to the others as
 * `#/schemas/<Name>`. zod writes a schema with a metadata `id` under `#/$defs/<id>`; `schemasOf` moves those and
 * rewrites the references.
 */
import { Option } from "effect";
import { z } from "zod";
import { ARGUMENT_META_KEYS } from "./argument.ts";

/** A JSON value. */
export type Json =
  null | boolean | number | string | ReadonlyArray<Json> | { readonly [key: string]: Json };

/** A JSON object. */
export type JsonObject = { readonly [key: string]: Json };

export const isJsonObject = (value: Json): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Whether a value is JSON (no `undefined`, function, bigint or non-finite number anywhere in it). */
export const isJson = (value: unknown): value is Json => {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJson);
  if (typeof value !== "object") return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return (
    (prototype === Object.prototype || prototype === null) && Object.values(value).every(isJson)
  );
};

/** A JSON text as its value; none when the text is no JSON. */
export const decodeJsonText = (text: string): Option.Option<Json> => {
  try {
    const value: unknown = JSON.parse(text);
    return isJson(value) ? Option.some(value) : Option.none();
  } catch {
    return Option.none();
  }
};

const SAFE_BOUND = Number.MAX_SAFE_INTEGER;

/** A JSON Schema as zod generates it: the root, and the definitions (`$defs`) its references name. */
export interface JsonSchemaDocument {
  readonly root: JsonObject;
  readonly definitions: JsonObject;
}

/**
 * The JSON Schema (draft 2020-12) of a zod schema as the contract publishes it, for `io` (`input`: what a decoder
 * accepts, a defaulted member optional; `output`: what a handler returns): the root and the `$defs` it references. The
 * package's argument metadata (`valueName`, `flagOnly`, …) is no JSON Schema keyword and is left out; an integer's safe
 * range (zod's `z.int()`) is left implied, as Annex V3 states it for every integer; and `propertyNames: {type: string}`,
 * which every JSON object meets, is left out of a map.
 */
export const jsonSchemaOf = (schema: z.ZodType, io: "input" | "output"): JsonSchemaDocument => {
  const generated = z.toJSONSchema(schema, {
    target: "draft-2020-12",
    io,
    override: ({ jsonSchema }) => {
      for (const key of ARGUMENT_META_KEYS) delete jsonSchema[key];
      if (jsonSchema.type === "integer" && jsonSchema.minimum === -SAFE_BOUND)
        delete jsonSchema.minimum;
      if (jsonSchema.type === "integer" && jsonSchema.maximum === SAFE_BOUND)
        delete jsonSchema.maximum;
      if (JSON.stringify(jsonSchema.propertyNames) === '{"type":"string"}')
        delete jsonSchema.propertyNames;
    },
  });
  // a JSON round trip: the result carries zod's own non-JSON members (`~standard`)
  const parsed: unknown = JSON.parse(JSON.stringify(generated));
  if (!isJson(parsed) || !isJsonObject(parsed))
    throw new Error("zod's JSON Schema is not a JSON object");
  const { $schema: _, $defs = {}, ...root } = parsed;
  if (!isJsonObject($defs)) throw new Error("zod's $defs is not a JSON object");
  return { root, definitions: $defs };
};

/** A name in a document's `schemas` (`schema-doc.schema.json` `schemaMap`). */
const SCHEMA_NAME = /^[A-Za-z][A-Za-z0-9]*$/u;

/**
 * A JSON Schema with its references rewritten into a document's `schemas`: `#/$defs/X` to `#/schemas/<names(X)>`, and
 * the root's own `#` (a recursive root) to `#/schemas/<root>`. An object schema with neither `properties`,
 * `patternProperties` nor `additionalProperties` says `additionalProperties: true`: Annex F3 makes a map's keys
 * selectable only when `additionalProperties` is a schema, `true` included, and a bare object would leave a published
 * map-key path unselectable; `additionalProperties: {}` (zod's loose object) is written `true` for the same reading.
 */
const rewrite = (node: Json, names: ReadonlyMap<string, string>, root: string): Json => {
  if (Array.isArray(node)) return node.map((item) => rewrite(item, names, root));
  if (!isJsonObject(node)) return node;
  if (
    node["type"] === "object" &&
    node["properties"] === undefined &&
    node["patternProperties"] === undefined &&
    node["additionalProperties"] === undefined
  )
    return rewrite({ ...node, additionalProperties: true }, names, root);
  return Object.fromEntries(
    Object.entries(node).map(([key, value]) => {
      if (key === "$ref" && value === "#") return [key, `#/schemas/${root}`];
      if (key === "$ref" && typeof value === "string" && value.startsWith("#/$defs/")) {
        const definition = value.slice("#/$defs/".length);
        return [key, `#/schemas/${names.get(definition) ?? definition}`];
      }
      if (key === "additionalProperties" && JSON.stringify(value) === "{}") return [key, true];
      return [key, rewrite(value, names, root)];
    }),
  );
};

/**
 * The schemas a command document needs for one output schema named `name` (zod's `output` reading: what a handler
 * returns): the root under `name` and every definition it references under its own name (`.meta({ id })`). A root that
 * is only a reference to a definition of the same name is that definition. A definition zod names itself (`__schema0`,
 * a recursive schema such as `z.json()` without an `id`) is no name a document may hold: it is published as `name`
 * and its number (`SchemaView1`).
 */
export const schemasOf = (name: string, schema: z.ZodType): Readonly<Record<string, Json>> => {
  const generated = jsonSchemaOf(schema, "output");
  let generatedNames = 0;
  const names = new Map(
    Object.keys(generated.definitions).map((key) => [
      key,
      SCHEMA_NAME.test(key) ? key : `${name}${++generatedNames}`,
    ]),
  );
  const root = rewrite(generated.root, names, name);
  const moved: Record<string, Json> = Object.fromEntries(
    Object.entries(generated.definitions).map(([key, value]) => [
      names.get(key) ?? key,
      rewrite(value, names, name),
    ]),
  );
  const selfReference =
    isJsonObject(root) && root["$ref"] === `#/schemas/${name}` && Object.keys(root).length === 1;
  return selfReference ? moved : { ...moved, [name]: root };
};
