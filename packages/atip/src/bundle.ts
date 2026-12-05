/**
 * The contract's own schemas inside a derived OpenAPI document (ATIP-0052 1.1 item 5, ATIP-0004 2.5.1).
 *
 * The operations `schema` and `skills.get` answer with schemas of the contract: `$ref`s to a published `$id`
 * (`https://atip.chorok.dev/2/catalog.schema.json#/$defs/data`). A generic OpenAPI tool cannot resolve those, and could not
 * type them if it did: the hosted schemas are the contract a validator uses, written in the whole of JSON Schema 2020-12
 * (`patternProperties`, `not`, `propertyNames`, `type` arrays, conditional branches of `allOf`). So the derived document
 * carries a copy of what it names: each schema of the contract it reaches becomes the component `atip.<file>.<def>`
 * (`atip.<file>` for a whole file), with the typed profile of ATIP-0052 1.1 item 5 applied. The hosted schemas themselves are
 * not touched, and a tool's own schemas are copied as they are. The Rust crate does the same (`crates/atip/src/bundle.rs`);
 * the two derive one document.
 */
import { CONTRACT_SCHEMAS } from "./contract-schemas.ts";
import { walkRefs } from "./fields.ts";
import { isJsonObject, type Json } from "./json.ts";

/** The base of every `$id` of the contract's schemas. */
const ID_BASE = "https://atip.chorok.dev/2/";

/** Where the components of a derived document are referred to from. */
const COMPONENTS = "#/components/schemas/";

/** A schema of the contract: a whole file of `schema/` (by its stem), or one entry of its `$defs`. */
export type ContractRef = { readonly stem: string; readonly def: string | undefined };

/** The schemas of the contract a document names, by component name. */
export type Wanted = Map<string, ContractRef>;

/** The name of a reference's component: `atip.<file>.<def>`, `atip.<file>` for a whole file. The one naming function. */
export const componentName = (ref: ContractRef): string => (ref.def === undefined ? `atip.${ref.stem}` : `atip.${ref.stem}.${ref.def}`);

/** `/$defs/<name>` of `stem`, the name of letters and digits. */
const defOf = (stem: string, fragment: string): ContractRef | undefined => {
  const def = /^\/\$defs\/([A-Za-z0-9]+)$/.exec(fragment)?.[1];
  return def === undefined ? undefined : { stem, def };
};

/** The schema a `$ref` names by the published `$id`: `https://atip.chorok.dev/2/<stem>.schema.json` with an optional `#/$defs/<name>`. */
export const publishedRef = (reference: string): ContractRef | undefined => {
  if (!reference.startsWith(ID_BASE)) return undefined;
  const rest = reference.slice(ID_BASE.length);
  const hash = rest.indexOf("#");
  const file = hash < 0 ? rest : rest.slice(0, hash);
  if (!file.endsWith(".schema.json")) return undefined;
  const stem = file.slice(0, -".schema.json".length);
  if (!Object.hasOwn(CONTRACT_SCHEMAS, stem)) return undefined;
  return hash < 0 ? { stem, def: undefined } : defOf(stem, rest.slice(hash + 1));
};

/** The schema a `$ref` inside the file `home` names: `#` (the file), `#/$defs/<name>`, or a published `$id`. */
const withinRef = (reference: string, home: string): ContractRef | undefined => {
  if (!reference.startsWith("#")) return publishedRef(reference);
  return reference === "#" ? { stem: home, def: undefined } : defOf(home, reference.slice(1));
};

/** Every `$ref` of `schema` (in schema positions) that names a published `$id` rewritten in place to its component, and the schemas it named added to `wanted`. */
export const rewriteContractRefs = (schema: Json, wanted: Wanted): void => {
  walkRefs(schema, (node) => {
    const reference = node["$ref"];
    if (typeof reference !== "string") return;
    const found = publishedRef(reference);
    if (found === undefined) return;
    node["$ref"] = `${COMPONENTS}${componentName(found)}`;
    wanted.set(componentName(found), found);
  });
};

const SCHEMA_KEYWORDS = [
  "items",
  "additionalProperties",
  "contains",
  "propertyNames",
  "not",
  "if",
  "then",
  "else",
  "unevaluatedProperties",
  "unevaluatedItems",
  "contentSchema",
];
const LIST_KEYWORDS = ["allOf", "anyOf", "oneOf", "prefixItems"];
const MAP_KEYWORDS = ["properties", "patternProperties", "$defs", "dependentSchemas"];

/** The keywords that say what shape a branch of an `allOf` has: a branch with none of them only constrains. */
const SHAPE_KEYWORDS = ["properties", "$ref", "type", "items", "enum", "const", "additionalProperties"];

/**
 * `node` as the typed profile of ATIP-0052 1.1 item 5 has it, in place, in a schema of the file `home`; the schemas its
 * references name are added to `found`:
 *
 * - a `$ref` names the component of what it refers to;
 * - `not` and `propertyNames` are dropped, and `additionalProperties: false` and `patternProperties` (the `x-` members
 *   of a closed object) become `additionalProperties: true`: the component is open, as a caller reads the schema;
 * - a `type` array of several types becomes a `oneOf` of one schema per type;
 * - a branch of an `allOf` that only constrains (it has none of `properties`, `$ref`, `type`, `items`, `enum`, `const`,
 *   `additionalProperties`) is dropped.
 */
const typed = (node: unknown, home: string, found: Wanted): void => {
  if (!isJsonObject(node)) return;
  const object = node as Record<string, Json>;
  delete object["not"];
  delete object["propertyNames"];
  const closed = object["additionalProperties"] === false;
  if (Object.hasOwn(object, "patternProperties") || closed) {
    delete object["patternProperties"];
    object["additionalProperties"] = true;
  }
  const reference = object["$ref"];
  if (typeof reference === "string") {
    const target = withinRef(reference, home);
    if (target !== undefined) {
      object["$ref"] = `${COMPONENTS}${componentName(target)}`;
      found.set(componentName(target), target);
    }
  }
  for (const key of SCHEMA_KEYWORDS) typed(object[key], home, found);
  for (const key of LIST_KEYWORDS) {
    const children = object[key];
    if (Array.isArray(children)) for (const child of children) typed(child, home, found);
  }
  for (const key of MAP_KEYWORDS) {
    const children = object[key];
    if (isJsonObject(children)) for (const child of Object.values(children)) typed(child, home, found);
  }
  const kinds = object["type"];
  if (Array.isArray(kinds) && kinds.filter((kind) => kind !== "null").length > 1) {
    delete object["type"];
    object["oneOf"] = kinds.map((kind) => ({ type: kind }));
  }
  const branches = object["allOf"];
  if (Array.isArray(branches)) {
    const kept = branches.filter((branch) => isJsonObject(branch) && SHAPE_KEYWORDS.some((key) => Object.hasOwn(branch, key)));
    if (kept.length === 0) delete object["allOf"];
    else object["allOf"] = kept;
  }
};

/** A copy of the schema as the file holds it, without the `$id`, `$schema` and `$defs` of a whole file; `undefined` when the file has no such entry. */
const contractSchema = (ref: ContractRef): Json | undefined => {
  const file = CONTRACT_SCHEMAS[ref.stem];
  if (file === undefined) return undefined;
  if (ref.def !== undefined) {
    const defs = file["$defs"];
    const def = isJsonObject(defs) ? defs[ref.def] : undefined;
    return def === undefined ? undefined : structuredClone(def);
  }
  const { $id: _id, $schema: _schema, $defs: _defs, ...whole } = file;
  return structuredClone(whole);
};

/**
 * The components of the schemas `wanted` and of every schema of the contract they refer to, by component name in name
 * order: the typed copies of the contract's schemas.
 */
export const contractComponents = (wanted: Wanted): Record<string, Json> => {
  const out: Record<string, Json> = {};
  const todo = [...wanted.values()];
  for (let next = todo.pop(); next !== undefined; next = todo.pop()) {
    const name = componentName(next);
    if (Object.hasOwn(out, name)) continue;
    const schema = contractSchema(next);
    if (schema === undefined) continue;
    const found: Wanted = new Map();
    typed(schema, next.stem, found);
    todo.push(...found.values());
    out[name] = schema;
  }
  return Object.fromEntries(Object.entries(out).toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
};

/** Members whose values are data, not schemas: a `$ref` in them is a value and stays as it is. */
const DATA_MEMBERS: Record<string, true> = { example: true, examples: true, default: true, enum: true, const: true };

/** Members whose values are maps of name to schema: a member named `default` there is a schema, not data. */
const NAMED_SCHEMAS: Record<string, true> = { properties: true, patternProperties: true, $defs: true, schemas: true, dependentSchemas: true };

/** Every `$ref` anywhere in `value` (outside data members) that names a published `$id`, rewritten in place, its schema added to `wanted`. */
const rewriteEverywhere = (value: Json, wanted: Wanted, named = false): void => {
  if (Array.isArray(value)) {
    for (const member of value) rewriteEverywhere(member, wanted);
    return;
  }
  if (!isJsonObject(value)) return;
  const node = value as Record<string, Json>;
  const reference = node["$ref"];
  const found = typeof reference === "string" && !named ? publishedRef(reference) : undefined;
  if (found !== undefined) {
    node["$ref"] = `${COMPONENTS}${componentName(found)}`;
    wanted.set(componentName(found), found);
  }
  for (const [key, member] of Object.entries(node))
    if (named || !Object.hasOwn(DATA_MEMBERS, key)) rewriteEverywhere(member, wanted, !named && Object.hasOwn(NAMED_SCHEMAS, key));
};

/**
 * An OpenAPI document a tool writes itself, with the contract's schemas carried as the derivation carries them: a copy of
 * `document` in which every `$ref` to a published `$id` (in `components.schemas`, in an inline schema under `paths`,
 * anywhere) names the component `atip.<file>.<def>`, and those components, in the typed profile, added to
 * `components.schemas` (ATIP-0052 1.1 item 5). `document` itself is not changed. A document that already has a component
 * whose name begins `atip.` is refused, since those names are the contract's.
 */
export const bundleContract = <D extends Record<string, unknown>>(document: D): D => {
  const copy = structuredClone(document) as Record<string, Json>;
  const components = isJsonObject(copy["components"]) ? (copy["components"] as Record<string, Json>) : {};
  const schemas = isJsonObject(components["schemas"]) ? (components["schemas"] as Record<string, Json>) : {};
  const taken = Object.keys(schemas).find((name) => name.startsWith("atip."));
  if (taken !== undefined) throw new Error(`components.schemas.${taken}: a component name beginning "atip." is the contract's (ATIP-0052 1.1 item 5)`);
  const wanted: Wanted = new Map();
  rewriteEverywhere(copy as Json, wanted);
  if (wanted.size === 0) return copy as D;
  Object.assign(schemas, contractComponents(wanted));
  components["schemas"] = schemas;
  copy["components"] = components;
  return copy as D;
};
