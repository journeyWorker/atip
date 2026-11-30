/**
 * Field selection (core 8.2, Annex F). A field path is a dot path into a record with `[]` into array elements; a member
 * whose name is not an identifier is a bracketed key `["…"]` in which only `\"` and `\\` are escapes, so each member has
 * one spelling and paths compare as text (F1). `project` keeps the selected and kept paths of every record (F4);
 * `selectable` says whether an output declares a path, a map key one deep included (F3); `relaxSchemas` gives the
 * schemas a projected `data` validates against (F5), which the derived OpenAPI and `tools/list` carry.
 */
import { isJsonObject, type Json, type JsonObject, type JsonSchema, pointerTokens } from "./json.ts";

export interface FieldStep {
  readonly name: string;
  /** `[]`: the step descends into each element of the array `name`. */
  readonly list: boolean;
}

/** What an output declares of its field selection (core 12.5.4 `fields`). */
export interface FieldsDeclaration {
  /** RFC 6901 pointer of the records in `data`, through object members; `""` is `data` itself. */
  readonly records: string;
  readonly paths: ReadonlyArray<string>;
  readonly keep?: ReadonlyArray<string>;
  readonly default?: ReadonlyArray<string>;
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** One step in its single spelling: `.name` (or `name` first) for an identifier, else `["…"]`. */
const formatStep = (step: FieldStep, first: boolean): string => {
  const name = IDENTIFIER.test(step.name)
    ? `${first ? "" : "."}${step.name}`
    : `["${step.name.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"]`;
  return step.list ? `${name}[]` : name;
};

/** The path of `steps` in its single spelling. */
export const formatFieldPath = (steps: ReadonlyArray<FieldStep>): string =>
  steps.map((step, index) => formatStep(step, index === 0)).join("");

/** A path's steps, or why it is not a field path in its one spelling (F1). */
export const parseFieldPath = (path: string): ReadonlyArray<FieldStep> | string => {
  const steps: Array<FieldStep> = [];
  let index = 0;
  while (index < path.length || steps.length === 0) {
    let name: string;
    if (path[index] === "[" && path[index + 1] === '"') {
      index += 2;
      name = "";
      for (;;) {
        const char = path[index];
        if (char === undefined) return `${path}: a bracketed key is not closed`;
        if (char === "\u0000") return `${path}: a key cannot hold U+0000`;
        if (char === "\\") {
          const escaped = path[index + 1];
          if (escaped !== '"' && escaped !== "\\") return `${path}: only \\" and \\\\ are escapes in a bracketed key`;
          name += escaped;
          index += 2;
        } else if (char === '"') {
          if (path[index + 1] !== "]") return `${path}: a bracketed key ends with "]`;
          index += 2;
          break;
        } else {
          name += char;
          index += 1;
        }
      }
      if (IDENTIFIER.test(name)) return `${path}: ${name} is an identifier, written with a dot, never in brackets`;
    } else {
      if (steps.length > 0) {
        if (path[index] !== ".") return `${path}: a step starts with . or [" at ${index}`;
        index += 1;
      }
      const match = IDENTIFIER.exec(path.slice(index).split(/[.[]/, 1)[0] ?? "");
      if (match === null) return `${path}: a name is letters, digits and _, or a bracketed key`;
      name = match[0];
      index += name.length;
    }
    const list = path.startsWith("[]", index);
    if (list) index += 2;
    steps.push({ name, list });
  }
  return steps;
};

/** The paths of a CLI `--fields` value: split at commas outside bracketed keys (binding-cli 3.3); `undefined` when a key is not closed. */
export const splitFieldList = (value: string): ReadonlyArray<string> | undefined => {
  const paths: Array<string> = [];
  let current = "";
  let quoted = false;
  for (let index = 0; index < value.length; index++) {
    const char = value[index] ?? "";
    if (quoted) {
      current += char;
      if (char === "\\") {
        current += value[index + 1] ?? "";
        index += 1;
      } else if (char === '"') quoted = false;
    } else if (char === ",") {
      paths.push(current);
      current = "";
    } else {
      if (char === '"' && current.endsWith("[")) quoted = true;
      current += char;
    }
  }
  if (quoted) return undefined;
  paths.push(current);
  return paths;
};

// ---------------------------------------------------------------------------------------------------- schemas

/** A schema node through `$ref` into `schemas` and the null-admitting union, to the object or array it is (F5). */
export const cutNode = (schemas: JsonObject, node: Json | undefined): JsonObject | undefined => {
  let current = node;
  for (let guard = 0; guard < 64 && isJsonObject(current); guard++) {
    const reference = current["$ref"];
    const anyOf = current["anyOf"];
    if (typeof reference === "string" && reference.startsWith("#/schemas/"))
      current = schemas[reference.slice("#/schemas/".length)];
    else if (
      Array.isArray(anyOf) &&
      anyOf.length === 2 &&
      anyOf.some((branch) => isJsonObject(branch) && branch["type"] === "null")
    )
      current = anyOf.find((branch) => !(isJsonObject(branch) && branch["type"] === "null"));
    else return current;
  }
  return undefined;
};

const propertiesOf = (node: JsonObject | undefined): JsonObject =>
  node !== undefined && isJsonObject(node["properties"]) ? node["properties"] : {};

/** The record schema of an output: through `records`, then into the elements of an array there (F2). */
export const recordSchema = (
  schemas: JsonObject,
  root: string,
  records: string,
): JsonObject | undefined => {
  let current = cutNode(schemas, schemas[root]);
  for (const token of pointerTokens(records)) current = cutNode(schemas, propertiesOf(current)[token]);
  return current?.["type"] === "array" ? cutNode(schemas, current["items"]) : current;
};

/** A map (F3): an object schema whose `additionalProperties` is a schema and whose `properties` is absent or empty. */
const isMap = (node: JsonObject | undefined): boolean =>
  node !== undefined &&
  (isJsonObject(node["additionalProperties"]) || node["additionalProperties"] === true) &&
  Object.keys(propertiesOf(node)).length === 0;

/** The schema the steps of a path reach from a record schema. */
const schemaAt = (
  schemas: JsonObject,
  record: JsonObject | undefined,
  steps: ReadonlyArray<FieldStep>,
): JsonObject | undefined => {
  let current = record;
  for (const step of steps) {
    current = cutNode(schemas, propertiesOf(current)[step.name]);
    if (step.list) current = current?.["type"] === "array" ? cutNode(schemas, current["items"]) : undefined;
  }
  return current;
};

/**
 * Whether an output selects `path` (F3, F4 rule 6): a declared or kept path, or one key of a declared map, one deep
 * (`labels[].region` through the declared `labels[]`).
 */
export const selectable = (
  schemas: JsonObject,
  root: string,
  fields: FieldsDeclaration,
  path: string,
): boolean => {
  const declared = [...fields.paths, ...(fields.keep ?? [])];
  if (declared.includes(path)) return true;
  const steps = parseFieldPath(path);
  if (typeof steps === "string" || steps.length < 2) return false;
  const last = steps.at(-1);
  if (last === undefined || last.list || last.name.includes("\u0000")) return false;
  const base = steps.slice(0, -1);
  if (!declared.includes(formatFieldPath(base))) return false;
  return isMap(schemaAt(schemas, recordSchema(schemas, root, fields.records), base));
};

/**
 * The schemas a projected `data` validates against (F5): `required` dropped from every object cut node at and below
 * the records of each output that declares `fields`.
 */
export const relaxSchemas = (
  schemas: JsonObject,
  outputs: ReadonlyArray<{ readonly schemaRef: string; readonly fields?: FieldsDeclaration }>,
): JsonObject => {
  const copy = structuredClone(schemas) as Record<string, Json>;
  for (const output of outputs) {
    if (output.fields === undefined) continue;
    const relax = (node: JsonObject | undefined): JsonObject | undefined => {
      if (node !== undefined && node["type"] !== "array") delete (node as Record<string, Json>)["required"];
      return node;
    };
    const record = relax(recordSchema(copy, output.schemaRef.replace("#/schemas/", ""), output.fields.records));
    for (const path of [...output.fields.paths, ...(output.fields.keep ?? []), ...(output.fields.default ?? [])]) {
      const steps = parseFieldPath(path);
      if (typeof steps === "string") continue;
      let at = record;
      for (const step of steps) {
        if (at === undefined) break;
        const properties = propertiesOf(at);
        const next = Object.hasOwn(properties, step.name)
          ? properties[step.name]
          : isJsonObject(at["additionalProperties"])
            ? at["additionalProperties"]
            : undefined;
        at = relax(cutNode(copy, next));
        if (step.list && at !== undefined) at = relax(cutNode(copy, at["items"]));
      }
    }
  }
  return copy;
};

// ---------------------------------------------------------------------------------------------------- projection

interface Trie {
  /** A kept path ends here: the member is kept whole. */
  covered: boolean;
  readonly children: Map<string, Trie>;
}

const trieOf = (paths: ReadonlyArray<string>): Trie => {
  const root: Trie = { covered: false, children: new Map() };
  for (const path of paths) {
    const steps = parseFieldPath(path);
    if (typeof steps === "string") continue;
    let node = root;
    for (const step of steps) {
      let child = node.children.get(step.name);
      if (child === undefined) {
        child = { covered: false, children: new Map() };
        node.children.set(step.name, child);
      }
      node = child;
    }
    node.covered = true;
  }
  return root;
};

/** A member projected by the kept paths below it (F4 rules 2-4): arrays keep every element, `null` stays. */
const projectValue = (value: Json, node: Trie): Json => {
  if (node.covered) return value;
  if (Array.isArray(value)) return value.map((element: Json) => projectValue(element, node));
  if (!isJsonObject(value)) return value;
  const out: Record<string, Json> = {};
  for (const [key, member] of Object.entries(value)) {
    const child = node.children.get(key);
    if (child !== undefined) out[key] = projectValue(member, child);
  }
  return out;
};

/** `data` with every record at `records` projected to `kept` (F4); members above the records stay as they are. */
export const project = (data: Json, records: string, kept: ReadonlyArray<string>): Json => {
  const trie = trieOf(kept);
  const visit = (value: Json, tokens: ReadonlyArray<string>): Json => {
    const [head, ...rest] = tokens;
    if (head === undefined) return projectValue(value, trie);
    if (!isJsonObject(value) || !Object.hasOwn(value, head)) return value;
    return { ...value, [head]: visit(value[head] as Json, rest) };
  };
  return visit(data, pointerTokens(records));
};

/** The `#/schemas/<Name>` an output's `schemaRef` names. */
export const refName = (ref: string): string => ref.replace("#/schemas/", "");

/** Every `$ref` of a schema, in schema positions. */
export const walkRefs = (schema: Json, visit: (node: Record<string, Json>) => void): void => {
  if (!isJsonObject(schema)) return;
  visit(schema as Record<string, Json>);
  for (const key of ["items", "additionalProperties", "contains", "propertyNames", "not", "if", "then", "else"])
    walkRefs(schema[key] as Json, visit);
  for (const key of ["allOf", "anyOf", "oneOf", "prefixItems"]) {
    const list = schema[key];
    if (Array.isArray(list)) for (const child of list) walkRefs(child as Json, visit);
  }
  for (const key of ["properties", "patternProperties", "$defs"]) {
    const map = schema[key];
    if (isJsonObject(map)) for (const child of Object.values(map)) walkRefs(child, visit);
  }
};

/** The names of `schemas` the roots reach through `#/schemas/` refs. */
export const reachable = (schemas: JsonSchema, roots: ReadonlyArray<string>): Set<string> => {
  const seen = new Set<string>();
  const todo = [...roots];
  while (todo.length > 0) {
    const name = todo.pop() as string;
    if (seen.has(name) || !Object.hasOwn(schemas, name)) continue;
    seen.add(name);
    walkRefs(schemas[name] as Json, (node) => {
      const ref = node["$ref"];
      if (typeof ref === "string" && ref.startsWith("#/schemas/")) todo.push(ref.slice("#/schemas/".length));
    });
  }
  return seen;
};
