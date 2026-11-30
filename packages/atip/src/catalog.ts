/**
 * The catalog (core 12) and the surfaces derived from it. `buildCatalog` turns a tool's operations into the CLI
 * catalog, the full one (core 12.2.2); `projectCatalog` gives the catalog another binding serves (no `cli`, no batch, no
 * artifact, no `path` argument without a shared file system). From a catalog come the derived `Input` schema of each
 * operation (core 4.2.2), the error and warning registries (6.5, 6.6), the OpenAPI 3.1 document (binding-http 5.2) and
 * the `tools/list` entries (binding-mcp 5.2), each a pure function of the catalog.
 */
import { z } from "zod";
import {
  type AnyDefinedError,
  coreErrors,
  type DefinedWarning,
  type RegistryEntry,
  SkillNotFound,
  type WarningEntry,
} from "./codes.ts";
import { refName, reachable, relaxSchemas, walkRefs } from "./fields.ts";
import { isJsonObject, type Json, type JsonObject, omitKeys } from "./json.ts";
import {
  type AnyOperation,
  type AnyOutput,
  type ArgumentDocument,
  type ArgumentEntry,
  argumentEntries,
  type Constraint,
  OPERATION_ID,
  type OutputSchema,
  reservedDocument,
  SAFE_INTEGER,
} from "./operation.ts";

export type Binding = "cli" | "http" | "mcp";
export type Level = "L1" | "L2";

/** A guide of `skills_show` (core 12.8). */
export interface GuideSpec {
  readonly name: string;
  readonly text: string;
  /** The full material, answered with `full: true`. */
  readonly full?: string;
}

/** What `defineTool` takes. */
export interface ToolSpec {
  /** The tool name (core 5.6, `^[a-z][a-z0-9]*(-[a-z0-9]+)*$`). */
  readonly name: string;
  readonly version: string;
  readonly level: Level;
  readonly pathShape?: ReadonlyArray<string>;
  /** The summary of every group (an id prefix of operations), by group id. */
  readonly groups?: Readonly<Record<string, string>>;
  readonly operations: ReadonlyArray<AnyOperation>;
  /** Codes besides the operations' own: a core code here gives it the tool's own wording. */
  readonly errors?: ReadonlyArray<AnyDefinedError>;
  readonly warnings?: ReadonlyArray<DefinedWarning>;
  /** The guides of `skills_show`, required at L2: the default first. */
  readonly guides?: ReadonlyArray<GuideSpec>;
  /** The operation the `schema` operation's examples name; default the first operation of the tree. */
  readonly schemaExample?: string;
}

/** One operation of a catalog: its document, its `schemas` answer and its full argument set. */
export interface CatalogOperation {
  readonly document: JsonObject;
  readonly schemas: JsonObject;
  /** The full argument set (Annex S2): own, shared and reserved ones, `fields` when implied. */
  readonly arguments: ReadonlyArray<ArgumentDocument | Omit<ArgumentDocument, "help">>;
  /** The defined operation; absent for `schema` and `skills_show`. */
  readonly definition?: AnyOperation;
}

export interface Catalog {
  readonly tool: string;
  readonly toolVersion: string;
  readonly binding: Binding;
  readonly level: Level;
  readonly stdio: boolean;
  readonly tree: JsonObject;
  readonly groups: ReadonlyMap<string, JsonObject>;
  readonly operations: ReadonlyMap<string, CatalogOperation>;
  readonly errors: ReadonlyArray<RegistryEntry>;
  readonly warnings: ReadonlyArray<WarningEntry>;
  readonly guides: ReadonlyArray<GuideSpec>;
}

// ---------------------------------------------------------------------------------------------------- Input

type AnyArgument = ArgumentDocument | Omit<ArgumentDocument, "help">;

/** The schema of one argument's value (core 4.2.2): its value type, `possibleValues` and `domain`. */
export const valueSchema = (argument: AnyArgument): JsonObject => {
  const domain = argument.domain ?? {};
  const type = argument.valueType ?? "string";
  let base: Record<string, Json>;
  if (type === "boolean") base = { type: "boolean" };
  else if (type === "integer") {
    base = { type: "integer" };
    if (domain["minimum"] === undefined && domain["exclusiveMinimum"] === undefined) base["minimum"] = -SAFE_INTEGER;
    if (domain["maximum"] === undefined && domain["exclusiveMaximum"] === undefined) base["maximum"] = SAFE_INTEGER;
  } else if (type === "number") base = { type: "number" };
  else if (type === "enum") base = { type: "string", enum: argument.possibleValues ?? [] };
  else if (type === "json") base = { type: ["string", "number", "boolean", "object", "array"] };
  else base = { type: "string" };
  return { ...base, ...domain };
};

/** The property of one argument in `Input` (core 4.2.2). */
export const propertySchema = (argument: AnyArgument): JsonObject => {
  const element = valueSchema(argument);
  const property: Record<string, Json> = argument.repeatable
    ? { type: "array", items: element, ...(argument.required ? { minItems: 1 } : {}) }
    : { ...element };
  if ("help" in argument && typeof argument.help === "string") property["description"] = argument.help;
  if (argument.default !== undefined) property["default"] = argument.default;
  return property;
};

/** The derived `Input` schema of a full argument set (core 4.2.2). */
export const deriveInput = (args: ReadonlyArray<AnyArgument>): JsonObject => {
  const required = args.filter((argument) => argument.required).map((argument) => argument.name);
  return {
    type: "object",
    additionalProperties: false,
    properties: Object.fromEntries(args.map((argument) => [argument.name, propertySchema(argument)])),
    ...(required.length > 0 ? { required } : {}),
  };
};

// ---------------------------------------------------------------------------------------------------- outputs

/** An output schema as JSON Schema with its named schemas: zod's `$defs` become `#/schemas/` entries. */
const outputJson = (schema: OutputSchema): { readonly root: JsonObject; readonly named: Record<string, JsonObject> } => {
  if (!(schema instanceof z.ZodType)) return { root: schema, named: {} };
  const json = z.toJSONSchema(schema, { io: "output", unrepresentable: "any" }) as Record<string, Json>;
  const named: Record<string, JsonObject> = {};
  const defs = json["$defs"];
  delete json["$schema"];
  delete json["$defs"];
  const rewrite = (node: JsonObject): JsonObject => {
    const copy = structuredClone(node) as Record<string, Json>;
    walkRefs(copy, (at) => {
      const ref = at["$ref"];
      if (typeof ref === "string" && ref.startsWith("#/$defs/")) at["$ref"] = `#/schemas/${ref.slice("#/$defs/".length)}`;
    });
    return copy;
  };
  if (isJsonObject(defs)) for (const [name, def] of Object.entries(defs)) if (isJsonObject(def)) named[name] = rewrite(def);
  return { root: rewrite(json), named };
};

// ---------------------------------------------------------------------------------------------------- builtins

const SCHEMA_ARGUMENTS: ReadonlyArray<ArgumentDocument> = [
  { name: "operation", help: "An operation or a group; without it, the tree", cli: { position: 0 } },
  { name: "schemas", valueType: "boolean", help: "The JSON Schemas of the operation: its input and its outputs" },
  { name: "errors", valueType: "boolean", help: "The error registry" },
  { name: "error", help: "One entry of the error registry, by code", cli: { valueName: "CODE" } },
  { name: "warnings", valueType: "boolean", help: "The warning registry" },
  { name: "warning", help: "One entry of the warning registry, by code", cli: { valueName: "CODE" } },
  { name: "search", help: "Operations ranked for a task", cli: { valueName: "TASK" } },
];
const SCHEMA_CONSTRAINTS: ReadonlyArray<Constraint> = [
  { rule: "atMostOne", names: ["operation", "errors", "error", "warnings", "warning", "search"] },
  { rule: "requires", if: { name: "schemas" }, require: ["operation"] },
];
const SKILLS_ARGUMENTS: ReadonlyArray<ArgumentDocument> = [
  {
    name: "name",
    domain: { pattern: "^[a-z][a-z0-9-]*$" },
    help: "The guide; without it, the default guide, which lists every guide",
    cli: { position: 0 },
  },
  { name: "full", valueType: "boolean", help: "Include the full material" },
];

const schemaOperation = (example: string): CatalogOperation => ({
  arguments: SCHEMA_ARGUMENTS,
  document: {
    kind: "operation",
    operation: "schema",
    summary: "Describe the tool: its operations, arguments, schemas and errors",
    effect: "read",
    arguments: SCHEMA_ARGUMENTS as unknown as Json,
    constraints: SCHEMA_CONSTRAINTS as unknown as Json,
    outputs: [{ schemaRef: "#/schemas/SchemaAnswer" }],
    input: { maxBytes: 4096 },
    examples: [{}, { operation: example }, { operation: example, schemas: true }, { errors: true }],
  },
  schemas: {
    kind: "schemas",
    operation: "schema",
    schemas: {
      SchemaAnswer: { $ref: "https://atip.dev/2/catalog.schema.json#/$defs/data" },
      Input: deriveInput(SCHEMA_ARGUMENTS),
    },
  },
});

const skillsOperation = (guides: ReadonlyArray<GuideSpec>): CatalogOperation => ({
  arguments: SKILLS_ARGUMENTS,
  document: {
    kind: "operation",
    operation: "skills_show",
    summary: "Show the guide for agents",
    effect: "read",
    arguments: SKILLS_ARGUMENTS as unknown as Json,
    errors: ["SKILL_NOT_FOUND"],
    outputs: [{ schemaRef: "#/schemas/Guide" }],
    input: { maxBytes: 4096 },
    examples: [{}, ...guides.slice(1, 2).map((guide) => ({ name: guide.name }))],
  },
  schemas: {
    kind: "schemas",
    operation: "skills_show",
    schemas: { Guide: { $ref: "https://atip.dev/2/guide.schema.json" }, Input: deriveInput(SKILLS_ARGUMENTS) },
  },
});

// ---------------------------------------------------------------------------------------------------- the catalog

/** The codes an operation document leaves implied (core 12.5.2), CLI-only ones included. */
export const impliedCodes = (document: JsonObject, args: ReadonlyArray<AnyArgument>): ReadonlyArray<string> => {
  const names = new Set(args.map((argument) => argument.name));
  const input = isJsonObject(document["input"]) ? document["input"] : {};
  return [
    "INPUT_INVALID",
    "INPUT_CONFLICT",
    "INPUT_TOO_LARGE",
    "OPERATION_NOT_FOUND",
    "OPERATION_REQUIRED",
    "AUTHENTICATION_REQUIRED",
    "INTERNAL",
    ...(names.has("commit") ? ["PLAN_STALE"] : []),
    ...(names.has("cursor") ? ["CURSOR_INVALID"] : []),
    ...(names.has("idempotencyKey") ? ["IDEMPOTENCY_KEY_CONFLICT"] : []),
    ...(input["batch"] === true ? ["BATCH_INCOMPLETE"] : []),
  ];
};

const outputDocument = (output: AnyOutput): JsonObject => {
  const common = {
    ...(output.schemaVersion === undefined || output.schemaVersion === "1.0" ? {} : { schemaVersion: output.schemaVersion }),
    ...(output.when === undefined ? {} : { when: output.when }),
  };
  if (output.kind === "stream")
    return { kind: "stream", schemaRef: `#/schemas/${output.name}`, eventRef: `#/schemas/${output.eventName}`, ...common };
  if (output.kind === "artifact")
    return { kind: "artifact", schemaRef: `#/schemas/${output.name}`, mediaType: output.mediaType, ...common };
  return {
    schemaRef: `#/schemas/${output.name}`,
    ...common,
    ...(output.fields === undefined ? {} : { fields: output.fields as unknown as Json }),
  };
};

/** One defined operation in the CLI catalog. */
const catalogOperation = (
  definition: AnyOperation,
  shared: ReadonlyMap<string, ArgumentDocument>,
): CatalogOperation => {
  const spec = definition.spec;
  const { entries } = argumentEntries(spec.input);
  const resolve = (entry: ArgumentEntry): AnyArgument =>
    typeof entry !== "string" ? entry : (shared.get(entry) ?? reservedDocument(entry));
  const args = entries.map(resolve);
  const outputs = spec.outputs as ReadonlyArray<AnyOutput>;
  if (outputs.some((output) => output.kind === "report" && output.fields !== undefined)) {
    if (args.some((argument) => argument.name === "fields"))
      throw new Error(`${spec.operation}: fields is implied by an output's fields and not declared (core 12.5.1)`);
    args.push(reservedDocument("fields"));
  }
  const schemas: Record<string, Json> = { ...(spec.schemas ?? {}) };
  for (const output of outputs) {
    const main = outputJson(output.schema);
    Object.assign(schemas, main.named, { [output.name]: main.root });
    if (output.kind === "stream") {
      const event = outputJson(output.event);
      Object.assign(schemas, event.named, { [output.eventName]: event.root });
    }
  }
  if (spec.batch !== undefined) {
    const batch = outputJson(spec.batch.schema);
    Object.assign(schemas, batch.named, { [spec.batch.name]: batch.root });
  }
  const documents = [
    ...outputs.map(outputDocument),
    ...(spec.batch === undefined
      ? []
      : [{ schemaRef: `#/schemas/${spec.batch.name}`, batch: true, ...(spec.batch.when === undefined ? {} : { when: spec.batch.when }) }]),
  ];
  const roots = documents.flatMap((output) => [output["schemaRef"], output["eventRef"]]).filter((ref) => typeof ref === "string");
  const keep = reachable(schemas, roots.map((ref) => refName(String(ref))));
  for (const name of roots.map((ref) => refName(String(ref))))
    if (!Object.hasOwn(schemas, name)) throw new Error(`${spec.operation}: no schema ${name}`);
  const validators = spec.validators ?? [];
  const input = {
    ...(spec.batch === undefined ? {} : { batch: true }),
    maxBytes: spec.maxBytes ?? 65536,
    ...(spec.batch === undefined ? {} : { maxItems: spec.batch.maxItems }),
  };
  const draft: Record<string, Json> = { input };
  const implied = impliedCodes(draft, args);
  const errors: Array<string> = [];
  for (const code of [
    ...(spec.errors ?? []).map((error: AnyDefinedError) => error.code),
    ...validators.map((validator) => validator.error.code),
    ...(spec.constraints ?? []).flatMap((constraint) => (constraint.code === undefined ? [] : [constraint.code])),
  ])
    if (!implied.includes(code) && !errors.includes(code)) errors.push(code);
  const document: JsonObject = {
    kind: "operation",
    operation: spec.operation,
    summary: spec.summary,
    effect: spec.effect,
    ...(spec.idempotency === undefined ? {} : { idempotency: spec.idempotency }),
    ...(spec.effectNote === undefined ? {} : { effectNote: spec.effectNote }),
    ...(spec.async === undefined ? {} : { async: { monitor: spec.async.monitor } }),
    ...(entries.length > 0 ? { arguments: entries as unknown as Json } : {}),
    ...(spec.constraints === undefined || spec.constraints.length === 0 ? {} : { constraints: spec.constraints as unknown as Json }),
    ...(validators.length === 0
      ? {}
      : {
          validators: validators.map((validator) => ({
            arguments: [...validator.arguments],
            code: validator.error.code,
            description: validator.description,
          })),
        }),
    ...(errors.length > 0 ? { errors } : {}),
    outputs: documents,
    input,
    examples: spec.examples as unknown as Json,
    ...(spec.extensions ?? {}),
  };
  return {
    definition,
    arguments: args,
    document,
    schemas: {
      kind: "schemas",
      operation: spec.operation,
      schemas: {
        ...Object.fromEntries(Object.entries(schemas).filter(([name]) => keep.has(name))),
        Input: deriveInput(args),
      },
      ...(validators.length === 0 ? {} : { rejects: validators.map((validator) => validator.rejects as unknown as Json) }),
    },
  };
};

const byId = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const treeEntry = (operation: CatalogOperation): JsonObject => ({
  operation: operation.document["operation"] as string,
  summary: operation.document["summary"] as string,
  effect: operation.document["effect"] as string,
});

/** The CLI catalog of a tool: every operation, `schema` and `skills_show` (at L2), every `cli` member. */
export const buildCatalog = (spec: ToolSpec): Catalog => {
  if (!/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(spec.name)) throw new Error(`${spec.name}: a tool name is kebab-case (core 5.6)`);
  const guides = spec.guides ?? [];
  if (spec.level === "L2" && guides.length === 0) throw new Error(`${spec.name}: an L2 tool serves skills_show and has a guide (core 12.8)`);
  const shared = new Map<string, ArgumentDocument>();
  const order: Array<string> = [];
  for (const definition of spec.operations)
    for (const argument of argumentEntries(definition.spec.input).shared) {
      const seen = shared.get(argument.name);
      if (seen !== undefined && JSON.stringify(seen) !== JSON.stringify(argument))
        throw new Error(`shared argument ${argument.name} is defined twice`);
      if (seen === undefined) order.push(argument.name);
      shared.set(argument.name, argument);
    }
  const operations = new Map<string, CatalogOperation>();
  for (const definition of spec.operations) {
    const id = definition.spec.operation as string;
    if (operations.has(id)) throw new Error(`${id} is defined twice`);
    operations.set(id, catalogOperation(definition, shared));
  }
  const ids = [...operations.keys()].toSorted(byId);
  operations.set("schema", schemaOperation(spec.schemaExample ?? ids[0] ?? "schema"));
  if (spec.level === "L2") operations.set("skills_show", skillsOperation(guides));
  const groupSummaries: Record<string, string> = { ...(spec.groups ?? {}), ...(spec.level === "L2" ? { skills: "Guides for agents: show" } : {}) };
  const groupIds = new Set<string>();
  for (const id of operations.keys()) {
    const words = id.split("_");
    if (spec.pathShape !== undefined && words.length > spec.pathShape.length)
      throw new Error(`${id} has more words than pathShape has labels (Annex S2 rule 16)`);
    for (let n = 1; n < words.length; n++) groupIds.add(words.slice(0, n).join("_"));
  }
  for (const id of groupIds) {
    if (operations.has(id)) throw new Error(`${id} is both a group and an operation (core 4.1.2)`);
    if (groupSummaries[id] === undefined) throw new Error(`group ${id} has no summary in defineTool({ groups })`);
  }
  const entries: Array<JsonObject> = [
    ...[...groupIds].map((id) => ({ operation: id, kind: "group", summary: groupSummaries[id] as string })),
    ...[...operations.values()].map(treeEntry),
  ].toSorted((a, b) => byId(a["operation"] as string, b["operation"] as string));
  const sorted = new Map([...operations.entries()].toSorted(([a], [b]) => byId(a, b)));
  // the registries: the tool's own rows replace the package's wording of a core code
  const registry = new Map<string, RegistryEntry>();
  const core = coreErrors(spec.name);
  const featureCodes = new Set(["INPUT_INVALID", "INPUT_CONFLICT", "INPUT_TOO_LARGE", "OPERATION_NOT_FOUND", "OPERATION_REQUIRED", "AUTHENTICATION_REQUIRED", "INTERNAL"]);
  for (const operation of sorted.values()) for (const code of impliedCodes(operation.document, operation.arguments)) featureCodes.add(code);
  for (const code of featureCodes) registry.set(code, core[code as keyof typeof core].entry);
  if (spec.level === "L2") registry.set(SkillNotFound.code, SkillNotFound.entry);
  for (const operation of spec.operations)
    for (const error of [...(operation.spec.errors ?? []), ...(operation.spec.validators ?? []).map((validator: { error: AnyDefinedError }) => validator.error)] as ReadonlyArray<AnyDefinedError>)
      if (!registry.has(error.code) || Object.hasOwn(core, error.code)) registry.set(error.code, error.entry);
  for (const error of spec.errors ?? []) registry.set(error.code, error.entry);
  const warnings = (spec.warnings ?? []).map((warning) => warning.entry).toSorted((a, b) => byId(a.code, b.code));
  const tree: JsonObject = {
    kind: "tree",
    binding: "cli",
    level: spec.level,
    ...(spec.pathShape === undefined ? {} : { pathShape: [...spec.pathShape] }),
    ...(order.length > 0 ? { arguments: order.map((name) => shared.get(name) as unknown as Json) } : {}),
    operations: entries,
  };
  const groups = new Map<string, JsonObject>();
  for (const id of [...groupIds].toSorted(byId))
    groups.set(id, {
      kind: "group",
      operation: id,
      summary: groupSummaries[id] as string,
      operations: entries.filter((entry) => {
        const child = entry["operation"] as string;
        return child.startsWith(`${id}_`) && child.split("_").length === id.split("_").length + 1;
      }),
    });
  return {
    tool: spec.name,
    toolVersion: spec.version,
    binding: "cli",
    level: spec.level,
    stdio: true,
    tree,
    groups,
    operations: sorted,
    errors: [...registry.values()].toSorted((a, b) => byId(a.code, b.code)),
    warnings,
    guides,
  };
};

/** Whether an operation takes a `path` argument. */
const takesPath = (operation: CatalogOperation): boolean =>
  operation.arguments.some((argument) => argument.valueType === "path");

/** The operation document a binding other than the CLI serves: no `cli`, no batch, no artifact (core 12.2.2). */
const projectOperation = (operation: CatalogOperation): CatalogOperation => {
  const document = operation.document;
  const outputs = (document["outputs"] as ReadonlyArray<JsonObject>).filter(
    (output) => output["batch"] !== true && output["kind"] !== "artifact",
  );
  const args = Array.isArray(document["arguments"])
    ? (document["arguments"] as ReadonlyArray<Json>).map((entry) => (isJsonObject(entry) ? omitKeys(entry, ["cli"]) : entry))
    : undefined;
  const projected: JsonObject = {
    ...document,
    ...(args === undefined ? {} : { arguments: args }),
    outputs,
    input: omitKeys(document["input"] as JsonObject, ["batch", "maxItems"]),
  };
  const all = operation.schemas["schemas"] as JsonObject;
  const keep = reachable(
    all,
    outputs.flatMap((output) => [output["schemaRef"], output["eventRef"]]).filter((ref) => typeof ref === "string").map((ref) => refName(String(ref))),
  );
  return {
    ...operation,
    arguments: operation.arguments.map((argument) => omitKeys(argument as unknown as JsonObject, ["cli"]) as unknown as AnyArgument),
    document: projected,
    schemas: { ...operation.schemas, schemas: Object.fromEntries(Object.entries(all).filter(([name]) => name === "Input" || keep.has(name))) },
  };
};

/**
 * The catalog `binding` serves (core 12.2.2): the CLI catalog as it is; on HTTP and MCP without `cli` members, batches
 * and artifacts, and without the operations that take a `path` argument unless an MCP server runs over stdio.
 */
export const projectCatalog = (cli: Catalog, binding: Binding, stdio = false): Catalog => {
  if (binding === "cli") return cli;
  const keepPath = binding === "mcp" && stdio;
  const operations = new Map<string, CatalogOperation>();
  for (const [id, operation] of cli.operations)
    if (keepPath || !takesPath(operation)) operations.set(id, projectOperation(operation));
  const keepEntry = (entry: JsonObject): boolean =>
    entry["kind"] === "group"
      ? [...operations.keys()].some((id) => id.startsWith(`${entry["operation"] as string}_`))
      : operations.has(entry["operation"] as string);
  const treeArguments = cli.tree["arguments"];
  const tree: JsonObject = {
    ...cli.tree,
    binding,
    ...(Array.isArray(treeArguments)
      ? { arguments: treeArguments.map((argument) => omitKeys(argument as JsonObject, ["cli"])) }
      : {}),
    operations: (cli.tree["operations"] as ReadonlyArray<JsonObject>).filter(keepEntry),
  };
  const groups = new Map<string, JsonObject>();
  for (const [id, group] of cli.groups)
    if (keepEntry({ kind: "group", operation: id }))
      groups.set(id, { ...group, operations: (group["operations"] as ReadonlyArray<JsonObject>).filter(keepEntry) });
  return { ...cli, binding, stdio, tree, groups, operations };
};

/** The operation ids of a catalog in tree order. */
export const operationIds = (catalog: Catalog): ReadonlyArray<string> => [...catalog.operations.keys()];

/**
 * The ids valid at the position of a named id (core 4.1.2): the direct children of the deepest group that is a proper
 * prefix of it, else the root entries; a group named itself lists its own children. Operations and groups, in tree order.
 */
export const expectedAt = (catalog: Catalog, id: string): ReadonlyArray<string> => {
  const entries = (catalog.tree["operations"] as ReadonlyArray<JsonObject>).map((entry) => entry["operation"] as string);
  const words = id.split("_");
  const below = (parent: string) => {
    const depth = parent === "" ? 1 : parent.split("_").length + 1;
    return entries.filter((entry) => (parent === "" || entry.startsWith(`${parent}_`)) && entry.split("_").length === depth);
  };
  if (catalog.groups.has(id)) return below(id);
  for (let n = words.length - 1; n >= 1; n--) {
    const prefix = words.slice(0, n).join("_");
    if (catalog.groups.has(prefix)) return below(prefix);
  }
  return below("");
};

// ---------------------------------------------------------------------------------------------------- searching

/** `schema` with `search` (core 12.7.1): the operations whose id or summary hold the query's words, best first. */
export const search = (catalog: Catalog, query: string): ReadonlyArray<JsonObject> => {
  const words = query.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 2);
  const scored = [...catalog.operations.values()].map((operation, index) => {
    const text = `${operation.document["operation"] as string} ${operation.document["summary"] as string}`.toLowerCase();
    const vocabulary = text.split(/[^a-z0-9]+/);
    const score = words.filter((word) => vocabulary.some((term) => term.startsWith(word) || word.startsWith(term) && term.length > 3)).length;
    return { operation, index, score };
  });
  return scored
    .filter((entry) => entry.score > 0)
    .toSorted((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => treeEntry(entry.operation));
};

// ---------------------------------------------------------------------------------------------------- surfaces

const ERROR_FRAGMENT: JsonObject = {
  type: "object",
  required: ["code", "message", "retryable", "refused"],
  properties: { code: { type: "string" }, message: { type: "string" }, retryable: { type: "boolean" }, refused: { type: "boolean" } },
};
const META_FRAGMENT: JsonObject = {
  type: "object",
  required: ["contract", "contractVersion", "schemaVersion", "tool", "toolVersion"],
  properties: {
    contract: { const: "atip/2" },
    contractVersion: { type: "string" },
    schemaVersion: { type: "string" },
    tool: { type: "string" },
    toolVersion: { type: "string" },
  },
};

type OutputDocument = { readonly schemaRef: string; readonly fields?: { readonly records: string; readonly paths: ReadonlyArray<string> } };

/** An operation's schemas on a derived surface: cut nodes relaxed (F5), `#/schemas/X` rewritten, `Input` left out. */
const surfaceSchemas = (operation: CatalogOperation, target: (name: string) => string): Record<string, Json> => {
  const outputs = operation.document["outputs"] as unknown as ReadonlyArray<OutputDocument>;
  const relaxed = relaxSchemas(operation.schemas["schemas"] as JsonObject, outputs);
  const out: Record<string, Json> = {};
  for (const [name, schema] of Object.entries(relaxed)) {
    if (name === "Input") continue;
    const copy = structuredClone(schema) as Json;
    walkRefs(copy, (node) => {
      const ref = node["$ref"];
      if (typeof ref === "string" && ref.startsWith("#/schemas/")) node["$ref"] = target(ref.slice("#/schemas/".length));
    });
    out[name] = copy;
  }
  return out;
};

/** `data` of a success: the one report output's schema, or a `oneOf` of them. */
const dataSchema = (operation: CatalogOperation, target: (name: string) => string): JsonObject => {
  const refs = (operation.document["outputs"] as ReadonlyArray<JsonObject>)
    .filter((output) => output["batch"] !== true && output["kind"] !== "artifact")
    .map((output) => ({ $ref: target(refName(output["schemaRef"] as string)) }));
  return refs.length === 1 ? (refs[0] as JsonObject) : { oneOf: refs };
};

/** The three MCP tools (binding-mcp): one per effect, each serving the operations of its effect. */
export const MCP_TOOLS = ["read", "write", "destructive"] as const;
export type McpTool = (typeof MCP_TOOLS)[number];

const DISCOVER = 'Call read with {"operation":"schema"} to discover the operations.';
const MCP_DESCRIPTIONS: Readonly<Record<McpTool, string>> = {
  read: `read: run an operation that only reads. ${DISCOVER}`,
  write: `write: run an operation that writes. ${DISCOVER}`,
  destructive: `destructive: run an operation that deletes or rewrites data; without commit it only previews. ${DISCOVER}`,
};

/**
 * The MCP `tools/list` entries (binding-mcp 5.2): the same three tools for every tool, `read`, `write` and
 * `destructive`, each taking `{operation, arguments}` and answering the envelope. The catalog is reached through `read`
 * with `{"operation": "schema"}`, not through `tools/list`.
 */
export const toolsList = (): ReadonlyArray<JsonObject> =>
  MCP_TOOLS.map((name) => ({
    name,
    description: MCP_DESCRIPTIONS[name],
    inputSchema: {
      type: "object",
      required: ["operation"],
      additionalProperties: false,
      properties: {
        operation: { type: "string", pattern: OPERATION_ID.source },
        arguments: { type: "object" },
      },
    },
    outputSchema: {
      type: "object",
      required: ["ok", "meta"],
      properties: { ok: { type: "boolean" }, data: {}, error: ERROR_FRAGMENT, meta: META_FRAGMENT },
    },
    annotations:
      name === "read"
        ? { readOnlyHint: true }
        : { readOnlyHint: false, destructiveHint: name === "destructive", idempotentHint: false },
  }));

/** Table T3: the HTTP status of an error code. */
export const httpStatus = (code: string, condition: string | undefined): number => {
  if (code === "AUTHENTICATION_REQUIRED") return 401;
  const table: Readonly<Record<string, number>> = {
    INVALID: 400,
    REQUIRED: 400,
    NOT_FOUND: 404,
    EXISTS: 409,
    CONFLICT: 409,
    STALE: 409,
    EXPIRED: 409,
    DENIED: 403,
    UNSUPPORTED: 501,
    TOO_LARGE: 413,
    CORRUPT: 500,
    UNAVAILABLE: 503,
    FAILED: 500,
    INCOMPLETE: 500,
    TIMEOUT: 504,
  };
  return condition === undefined ? 500 : (table[condition] ?? 500);
};

const STATUS_TEXT: Readonly<Record<number, string>> = {
  200: "Success",
  202: "Accepted: the work was started and is not done",
  400: "Refused: the request is invalid or lacks something it needs",
  401: "Refused: authentication is required",
  403: "Refused: the caller is not permitted",
  404: "Refused: a named object does not exist",
  409: "Refused: the request conflicts with the target's state or an earlier answer",
  413: "Refused: the request is too large",
  415: "Refused: the media type is not application/json",
  500: "The operation failed, or the tool did",
  501: "Refused: not supported here",
  503: "Refused: unavailable now; repeat later",
  504: "The wait ran out of time",
};

/** The OpenAPI 3.1 document of an HTTP catalog (binding-http 5.2.1), one `post` per operation in catalog order. */
export const openApi = (catalog: Catalog, conditionOf: (code: string) => string | undefined): JsonObject => {
  const paths: Record<string, Json> = {};
  const schemas: Record<string, Json> = {
    FailureEnvelope: { type: "object", required: ["ok", "error", "meta"], properties: { ok: { const: false }, error: ERROR_FRAGMENT, meta: META_FRAGMENT } },
  };
  for (const [id, operation] of catalog.operations) {
    const document = operation.document;
    const target = (name: string) => `#/components/schemas/${id}.${name}`;
    for (const [name, schema] of Object.entries(surfaceSchemas(operation, target))) schemas[`${id}.${name}`] = schema;
    const outputs = document["outputs"] as ReadonlyArray<JsonObject>;
    const streamOutput = outputs.find((output) => output["kind"] === "stream");
    const ok = document["async"] === undefined ? 200 : 202;
    const responses: Record<string, Json> = {
      [ok]:
        streamOutput === undefined
          ? {
              description: STATUS_TEXT[ok] as string,
              content: {
                "application/json": {
                  schema: { type: "object", required: ["ok", "data", "meta"], properties: { ok: { const: true }, data: dataSchema(operation, target), meta: META_FRAGMENT } },
                },
              },
            }
          : {
              description: STATUS_TEXT[ok] as string,
              content: {
                "text/event-stream": {
                  schema: { type: "string" },
                  "x-atip-stream": {
                    eventRef: target(refName(streamOutput["eventRef"] as string)),
                    schemaRef: target(refName(streamOutput["schemaRef"] as string)),
                  },
                },
              },
            },
    };
    const codes = [
      ...((document["errors"] as ReadonlyArray<string> | undefined) ?? []),
      ...impliedCodes(document, operation.arguments).filter((code) => code !== "INPUT_CONFLICT" && code !== "BATCH_INCOMPLETE"),
    ];
    // the statuses the codes map to, and 415 (a media type is judged on every operation route)
    for (const status of [...new Set([...codes.map((code) => httpStatus(code, conditionOf(code))), 415])].toSorted((a, b) => a - b))
      responses[status] = {
        description: STATUS_TEXT[status] as string,
        content: { "application/json": { schema: { $ref: "#/components/schemas/FailureEnvelope" } } },
      };
    paths[`/${id.split("_").join("/")}`] = {
      post: {
        operationId: id,
        summary: document["summary"] as string,
        ...(document["effectNote"] === undefined ? {} : { description: document["effectNote"] }),
        "x-atip-effect": document["effect"] as string,
        ...(document["idempotency"] === undefined ? {} : { "x-atip-idempotency": document["idempotency"] }),
        requestBody: { required: true, content: { "application/json": { schema: (operation.schemas["schemas"] as JsonObject)["Input"] as Json } } },
        responses,
      },
    };
  }
  return {
    openapi: "3.1.1",
    info: {
      title: catalog.tool,
      version: catalog.toolVersion,
      description: `${catalog.tool} over HTTP: every operation is a POST with a JSON body. The operation schema describes every operation, argument and error${catalog.level === "L2" ? "; the guide is the operation skills_show" : ""}.`,
      "x-atip": { contract: "atip/2", contractVersion: "2.0", level: catalog.level },
    },
    paths,
    components: { schemas },
  };
};
