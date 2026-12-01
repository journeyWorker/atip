/**
 * Declaring an operation (core 4, 12.5): `defineOperation` takes the operation id, a zod object as the input (one
 * member per named argument), the effect and idempotency, the outputs and the errors, and the handler. The argument
 * objects of the catalog are derived from the zod schemas: the value type and `domain` from zod's JSON Schema, `help`
 * from `.describe()`/`description`, `required` and `default` from `.optional()`/`.default()`, and the command-line facts
 * (`position`, `short`, `env`, `commaList`, `count`, `valueName`, `variadic`) from `.meta({ cli: {...} })`.
 *
 * `sharedArgument` names an argument shared across operations (`tree.arguments`), `reserved` holds the reserved
 * arguments in their fixed shapes (core 4.3.1), `pathArgument` and `jsonArgument` give the two value types zod has no
 * type of its own for.
 */
import type { Effect } from "effect";
import { z } from "zod";
import type { AnyDefinedError, CoreFailure, FailureOf, Step, Warning, WorkState } from "./codes.ts";
import type { FieldsDeclaration } from "./fields.ts";
import { isJsonObject, type Json, type JsonObject, type JsonSchema } from "./json.ts";
import { checkValue } from "./schema-check.ts";

export const SAFE_INTEGER = 9007199254740991;

/** The id grammar (core 4.1.1). */
export const OPERATION_ID = /^[a-z][a-z0-9]*(-[a-z0-9]+)*(_[a-z][a-z0-9]*(-[a-z0-9]+)*)*$/;
const ARGUMENT_NAME = /^[a-z][a-z0-9]*([A-Z][a-z0-9]*)*$/;

export type Effect_ = "read" | "write" | "destructive";
export type Idempotency = "replay-safe" | "content-keyed" | "appends" | "once";
export type ValueType = "boolean" | "integer" | "number" | "string" | "enum" | "path" | "json";

/** The `cli` member of an argument (binding-cli 2.3). */
export interface CliFacts {
  readonly position?: number;
  readonly variadic?: boolean;
  readonly short?: string;
  readonly valueName?: string;
  readonly env?: string;
  readonly commaList?: boolean;
  readonly count?: boolean;
}

/** An argument object of the catalog (core 12.5.1), members at their default omitted. */
export interface ArgumentDocument {
  readonly name: string;
  readonly valueType?: Exclude<ValueType, "string">;
  readonly possibleValues?: ReadonlyArray<string>;
  readonly required?: true;
  readonly repeatable?: true;
  readonly default?: Json;
  readonly defaultNote?: string;
  readonly domain?: JsonObject;
  readonly help: string;
  readonly cli?: CliFacts;
}

// ---------------------------------------------------------------------------------------------------- argument tags

type Tag =
  | { readonly kind: "shared"; readonly name: string }
  | { readonly kind: "reserved"; readonly name: string }
  | { readonly kind: "path" }
  | { readonly kind: "json"; readonly domain: JsonObject };

/** Tags by zod definition: `.meta()` and `.describe()` clone a schema around the same definition, so a tag survives them. */
const tags = new WeakMap<object, Tag>();
const tagOf = (schema: z.ZodType): Tag | undefined => tags.get(schema._zod.def);

const tagged = <S extends z.ZodType>(schema: S, tag: Tag): S => {
  tags.set(schema._zod.def, tag);
  return schema;
};

/**
 * An argument shared by several operations (core 12.3 `tree.arguments`): operations that use this very schema under
 * `name` refer to it by name. An operation that changes it (`.optional()`, another default) defines its own.
 */
export const sharedArgument = <S extends z.ZodType>(name: string, schema: S): S => tagged(schema, { kind: "shared", name });

/** A `path` argument (core 4.2.1): a string naming a file-system path, only in catalogs whose caller shares the files. */
export const pathArgument = (): z.ZodString => tagged(z.string(), { kind: "path" });

/**
 * A `json` argument (core 4.2.1): any JSON value but a top-level `null`, restricted by `domain` (Annex V1). The domain
 * is the catalog's as it stands and is checked as JSON Schema.
 */
export const jsonArgument = (domain: JsonObject = {}): z.ZodType<Json> =>
  tagged(
    z.custom<Json>((value) => value !== null && value !== undefined && checkValue(value as Json, { ...domain }) === undefined),
    { kind: "json", domain },
  );

/** 1 to 255 printable ASCII characters, no space, no control character (core 4.3.1). */
const IDEMPOTENCY_KEY_PATTERN = "^[!-~]{1,255}$";

const reservedArgument = <S extends z.ZodType>(name: string, schema: S): S => tagged(schema, { kind: "reserved", name });

/**
 * The reserved arguments in their fixed shapes (core 4.3.1), listed by name in the operation document. An operation
 * that gives one a default or its own help defines it in full under the same name instead (core 12.5.1).
 */
export const reserved = {
  commit: reservedArgument("commit", z.boolean().optional()),
  // an empty planDigest or cursor is refused by its own code, PLAN_STALE or CURSOR_INVALID (core 4.3.1)
  planDigest: reservedArgument("planDigest", z.string().optional()),
  limit: reservedArgument("limit", z.int().min(1).optional()),
  cursor: reservedArgument("cursor", z.string().optional()),
  all: reservedArgument("all", z.boolean().optional()),
  dryRun: reservedArgument("dryRun", z.boolean().optional()),
  idempotencyKey: reservedArgument("idempotencyKey", z.string().regex(new RegExp(IDEMPOTENCY_KEY_PATTERN, "u")).optional()),
  wait: reservedArgument("wait", z.boolean().optional()),
  timeout: reservedArgument("timeout", z.string().optional()),
} as const;

/**
 * The reserved arguments and their fixed shapes (core 4.3.1); `control` marks the six control arguments (4.3.2). A
 * reserved argument named by string derives its `Input` property from this row: `limit` and `idempotencyKey` carry a
 * domain. An out-of-domain `idempotencyKey` is `INPUT_INVALID`; an empty `planDigest` or `cursor` reaches the core, which
 * answers `PLAN_STALE` or `CURSOR_INVALID` (core 4.3.1).
 */
export const RESERVED: Readonly<
  Record<string, { readonly valueType: ValueType; readonly repeatable?: true; readonly domain?: JsonObject; readonly control: boolean }>
> = {
  commit: { valueType: "boolean", control: true },
  planDigest: { valueType: "string", control: true },
  limit: { valueType: "integer", domain: { minimum: 1 }, control: true },
  cursor: { valueType: "string", control: true },
  all: { valueType: "boolean", control: true },
  fields: { valueType: "string", repeatable: true, control: true },
  dryRun: { valueType: "boolean", control: false },
  idempotencyKey: { valueType: "string", domain: { pattern: IDEMPOTENCY_KEY_PATTERN }, control: false },
  wait: { valueType: "boolean", control: false },
  timeout: { valueType: "string", control: false },
};

export const CONTROL_ARGUMENTS = ["commit", "planDigest", "limit", "cursor", "all", "fields"] as const;

/** The argument object a reserved argument named by string stands for (no `help`: core 4.2.2). */
export const reservedDocument = (name: string): Omit<ArgumentDocument, "help"> => {
  const row = RESERVED[name];
  if (row === undefined) throw new Error(`${name} is no reserved argument`);
  return {
    name,
    ...(row.valueType === "string" ? {} : { valueType: row.valueType as Exclude<ValueType, "string"> }),
    ...(row.repeatable ? { repeatable: true as const } : {}),
    ...(row.domain === undefined ? {} : { domain: row.domain }),
  };
};

// ---------------------------------------------------------------------------------------------------- derivation

/** The members of a zod definition the derivation reads: the wrapped schema, an array's element, a default. */
const wrapped = (def: object, key: "innerType" | "element"): z.ZodType | undefined => {
  const member: unknown = key in def ? Reflect.get(def, key) : undefined;
  return member instanceof z.ZodType ? member : undefined;
};

const META_KEYS = ["cli", "description", "defaultNote", "id", "title", "examples", "deprecated"];

/** The argument object zod schema `schema` derives under `name` (core 12.5.1). Throws on what the catalog cannot say. */
export const deriveArgument = (name: string, schema: z.ZodType): ArgumentDocument => {
  const where = `argument ${name}`;
  if (!ARGUMENT_NAME.test(name) || name.endsWith("Id"))
    throw new Error(`${where}: an argument name is lower camelCase and does not end in Id (core 4.1.4)`);
  if (["json", "input", "help", "version"].includes(name)) throw new Error(`${where}: the name is reserved for a CLI flag (core 4.3.3)`);
  let meta: Record<string, unknown> = {};
  let optional = false;
  let defaultValue: unknown;
  let hasDefault = false;
  let repeatable = false;
  let current = schema;
  for (;;) {
    meta = { ...(z.globalRegistry.get(current) ?? {}), ...meta };
    const def = current._zod.def;
    const inner = wrapped(def, "innerType");
    const element = wrapped(def, "element");
    if (def.type === "optional" && inner) optional = true;
    else if ((def.type === "default" || def.type === "prefault") && inner) {
      hasDefault = true;
      defaultValue = Reflect.get(def, "defaultValue");
    } else if ((def.type === "readonly" || def.type === "nonoptional") && inner) {
      // a wrapper that changes nothing the catalog says
    } else if (def.type === "array" && element && !repeatable && tagOf(current)?.kind !== "json") {
      repeatable = true;
      current = element;
      continue;
    } else break;
    current = inner as z.ZodType;
  }
  const tag = tagOf(current);
  let valueType: ValueType;
  let possibleValues: ReadonlyArray<string> | undefined;
  let domain: Record<string, Json> = {};
  if (tag?.kind === "json") {
    valueType = "json";
    domain = { ...tag.domain };
  } else {
    const json = z.toJSONSchema(current, { io: "input", unrepresentable: "any" }) as Record<string, Json>;
    meta = { ...json, ...meta };
    for (const key of ["$schema", "default", ...META_KEYS]) delete json[key];
    const type = json["type"];
    delete json["type"];
    if (Array.isArray(json["enum"]) && type === "string") {
      valueType = "enum";
      possibleValues = json["enum"] as ReadonlyArray<string>;
      delete json["enum"];
    } else if (type === "boolean" || type === "number" || type === "string") valueType = tag?.kind === "path" ? "path" : type;
    else if (type === "integer") {
      valueType = "integer";
      if (json["minimum"] === -SAFE_INTEGER) delete json["minimum"];
      if (json["maximum"] === SAFE_INTEGER) delete json["maximum"];
    } else throw new Error(`${where}: zod type ${String(type)} is no argument value type; use jsonArgument for JSON`);
    domain = json;
  }
  const cli = isJsonObject(meta["cli"]) ? (meta["cli"] as CliFacts) : undefined;
  const help = meta["description"];
  if (typeof help !== "string" || help === "") throw new Error(`${where}: give it a description (help, core 12.5.1)`);
  if (cli?.count === true) {
    if (valueType !== "integer" || repeatable) throw new Error(`${where}: cli.count is for one integer`);
    if (hasDefault && defaultValue === 0) hasDefault = false;
    optional = true;
  }
  if (valueType === "boolean") {
    if (hasDefault && defaultValue !== false) throw new Error(`${where}: a boolean defaults to false (core 4.2.1)`);
    hasDefault = false;
    optional = true;
  }
  const defaultNote = meta["defaultNote"];
  return {
    name,
    ...(valueType === "string" ? {} : { valueType }),
    ...(possibleValues === undefined ? {} : { possibleValues }),
    ...(optional || hasDefault ? {} : { required: true as const }),
    ...(repeatable ? { repeatable: true as const } : {}),
    ...(hasDefault ? { default: defaultValue as Json } : {}),
    ...(typeof defaultNote === "string" ? { defaultNote } : {}),
    ...(Object.keys(domain).length > 0 ? { domain } : {}),
    help,
    ...(cli === undefined ? {} : { cli: cliWithoutDefaults(name, cli) }),
  };
};

/** `cli` with its default members left out (binding-cli 9.2 rule 4). */
const cliWithoutDefaults = (name: string, cli: CliFacts): CliFacts => {
  const upper = name.replace(/[A-Z]/g, (c) => `_${c}`).toUpperCase();
  return Object.fromEntries(
    Object.entries(cli).filter(
      ([key, value]) =>
        value !== undefined &&
        !(["variadic", "commaList", "count"].includes(key) && value === false) &&
        !(key === "valueName" && value === upper),
    ),
  ) as CliFacts;
};

/** One entry of an operation's `arguments`: a reserved or shared argument by name, or its own argument object. */
export type ArgumentEntry = string | ArgumentDocument;

/** The entries of an input object: a tagged schema by name, any other member as its derived argument object. */
export const argumentEntries = (
  input: z.ZodObject,
): { readonly entries: ReadonlyArray<ArgumentEntry>; readonly shared: ReadonlyArray<ArgumentDocument> } => {
  const entries: Array<ArgumentEntry> = [];
  const shared: Array<ArgumentDocument> = [];
  for (const [name, schema] of Object.entries(input.shape as Record<string, z.ZodType>)) {
    const tag = tagOf(schema);
    if (tag?.kind === "reserved" || tag?.kind === "shared") {
      if (tag.name !== name) throw new Error(`argument ${name}: the ${tag.kind} argument ${tag.name} keeps its name`);
      entries.push(name);
      if (tag.kind === "shared") shared.push(deriveArgument(name, schema));
      continue;
    }
    const document = deriveArgument(name, schema);
    const fixed = RESERVED[name];
    if (fixed !== undefined && (document.valueType ?? "string") !== fixed.valueType)
      throw new Error(`argument ${name}: the reserved argument keeps its value type ${fixed.valueType} (core 4.3.1)`);
    entries.push(document);
  }
  return { entries, shared };
};

// ---------------------------------------------------------------------------------------------------- outputs

/** An output's schema: a zod schema (its JSON Schema derived with zod) or a JSON Schema as it stands. */
export type OutputSchema = z.ZodType | JsonSchema;

type DataOf<S> = S extends z.ZodType ? z.input<S> : Json;

/** A report output (core 12.5.4). */
export interface ReportOutput<S extends OutputSchema = OutputSchema> {
  readonly kind: "report";
  readonly name: string;
  readonly schema: S;
  readonly schemaVersion?: string;
  readonly when?: string;
  readonly fields?: FieldsDeclaration;
}

/** A stream output (core 10): the `end` result's schema and the schema of each event. */
export interface StreamOutput<S extends OutputSchema = OutputSchema, V extends OutputSchema = OutputSchema> {
  readonly kind: "stream";
  readonly name: string;
  readonly schema: S;
  readonly eventName: string;
  readonly event: V;
  readonly schemaVersion?: string;
  readonly when?: string;
}

/** An artifact output (core 12.5.4): raw bytes of `mediaType` in CLI text mode, `data` of `schema` in JSON mode. */
export interface ArtifactOutput<S extends OutputSchema = OutputSchema> {
  readonly kind: "artifact";
  readonly name: string;
  readonly schema: S;
  readonly mediaType: string;
  readonly schemaVersion?: string;
  readonly when?: string;
}

export type AnyOutput = ReportOutput | StreamOutput | ArtifactOutput;

interface OutputOptions {
  readonly schemaVersion?: string;
  readonly when?: string;
}

export const report = <S extends OutputSchema>(
  name: string,
  schema: S,
  options: OutputOptions & { readonly fields?: FieldsDeclaration } = {},
): ReportOutput<S> => ({ kind: "report", name, schema, ...options });

export const stream = <S extends OutputSchema, V extends OutputSchema>(
  name: string,
  schema: S,
  eventName: string,
  event: V,
  options: OutputOptions = {},
): StreamOutput<S, V> => ({ kind: "stream", name, schema, eventName, event, ...options });

export const artifact = <S extends OutputSchema>(
  name: string,
  mediaType: string,
  schema: S,
  options: OutputOptions = {},
): ArtifactOutput<S> => ({ kind: "artifact", name, schema, mediaType, ...options });

/** The data type of a list of outputs. */
export type OutputData<O extends ReadonlyArray<AnyOutput>> = DataOf<O[number]["schema"]>;
/** The event type of a list of outputs. */
export type EventData<O extends ReadonlyArray<AnyOutput>> = Extract<O[number], StreamOutput> extends StreamOutput<
  OutputSchema,
  infer V
>
  ? DataOf<V>
  : never;

// ---------------------------------------------------------------------------------------------------- constraints

/** A stateless relation between arguments (core 12.5.3). */
export type Constraint =
  | {
      readonly rule: "atLeastOne" | "exactlyOne" | "atMostOne";
      readonly names: ReadonlyArray<string>;
      readonly code?: string;
      readonly help?: string;
    }
  | {
      readonly rule: "requires";
      readonly if: { readonly name: string; readonly in?: ReadonlyArray<Json> };
      readonly require: ReadonlyArray<string>;
      readonly code?: string;
      readonly help?: string;
    }
  | {
      readonly rule: "forbids";
      readonly if: { readonly name: string; readonly in?: ReadonlyArray<Json> };
      readonly forbid: ReadonlyArray<string>;
      readonly code?: string;
      readonly help?: string;
    };

const group =
  (rule: "atLeastOne" | "exactlyOne" | "atMostOne") =>
  (...names: ReadonlyArray<string>): Constraint => ({ rule, names });
export const atLeastOne = group("atLeastOne");
export const exactlyOne = group("exactlyOne");
export const atMostOne = group("atMostOne");
export const requires = (name: string, require: ReadonlyArray<string>, values?: ReadonlyArray<Json>): Constraint => ({
  rule: "requires",
  if: values === undefined ? { name } : { name, in: values },
  require,
});
export const forbids = (name: string, forbid: ReadonlyArray<string>, values?: ReadonlyArray<Json>): Constraint => ({
  rule: "forbids",
  if: values === undefined ? { name } : { name, in: values },
  forbid,
});

/**
 * A validator (core 12.5.3): a stateless check outside domains and constraints, with its registered refusal code.
 * `check` returns nothing for a valid document, or the refusal's reason, message and field (default the first named
 * argument). `rejects` are input documents it refuses, for the `schemas` answer.
 */
export interface Validator<Args> {
  readonly arguments: ReadonlyArray<string>;
  readonly error: AnyDefinedError;
  readonly description: string;
  readonly rejects: ReadonlyArray<JsonObject>;
  readonly check: (args: Args) => { readonly message: string; readonly reason?: string; readonly field?: string } | undefined;
}

// ---------------------------------------------------------------------------------------------------- answers

/** What an answer says besides `data` (core 5.6), for `answer(data, extras)`. */
export interface AnswerExtras {
  readonly next?: ReadonlyArray<Step>;
  readonly warnings?: ReadonlyArray<Warning>;
  /** A paged answer (core 8.1): the step to the next page is added from `nextCursor`. */
  readonly page?: { readonly returned: number; readonly nextCursor?: string; readonly total?: number };
  /** Accepted work (core 9.1) or a monitor's work (9.2); a start answer's state is always `working`. */
  readonly work?: { readonly id: string; readonly state?: WorkState };
  readonly truncated?: { readonly path: string; readonly kept: number; readonly total?: number; readonly bytes?: number; readonly maxBytes?: number };
  readonly context?: JsonObject;
  readonly coverage?: Json;
  /** The output `data` follows when the operation declares several (core 5.6 `output`). */
  readonly output?: string;
  /** In a CLI batch: the item changed nothing (`status: "unchanged"`). */
  readonly unchanged?: boolean;
}

/** A handler's answer with more than `data`. */
export class Answer<D = unknown> {
  constructor(
    readonly data: D,
    readonly extras: AnswerExtras,
  ) {}
}

/** `data` with `meta` members: next steps, warnings, a page, accepted work. */
export const answer = <D>(data: D, extras: AnswerExtras = {}): Answer<D> => new Answer(data, extras);

// ---------------------------------------------------------------------------------------------------- handlers

/** What a handler is given besides its arguments. */
export interface OperationContext<Event = never> {
  readonly operation: string;
  readonly binding: "cli" | "http" | "mcp";
  /** The authenticated caller, when the binding has one. */
  readonly caller?: string;
  /** The arguments as the request gave them (no defaults filled): what a step that repeats the request carries. */
  readonly request: JsonObject;
  /** Emits one stream `event` (core 10); only on an operation with a stream output. */
  readonly emit: (event: Event) => Promise<void>;
}

export type Handler<Args, D, F, Event = never> = (
  args: Args,
  context: OperationContext<Event>,
) => Effect.Effect<D | Answer<D>, F>;

/** A destructive report without the members the package sets: `committed`, `planDigest` and, in a plan, `effects`. */
type Unset<D, K extends string> = D extends object ? Omit<D, K> : D;

/** A destructive operation's plan (core 7.5): what a commit would do, computed without any effect. */
export interface Plan<D> {
  /** The report of the preview without `committed`, `planDigest` and `effects`, which the package adds. */
  readonly data: Unset<D, "committed" | "planDigest" | "effects">;
  readonly effects: ReadonlyArray<JsonObject>;
  /** A digest a remote backend computed; absent, the package computes it over the plan and the arguments. */
  readonly digest?: string;
  /** The message of `PLAN_STALE` when this plan's digest is not the one committed. */
  readonly staleMessage?: string;
}

/**
 * A destructive operation's two halves: `plan` makes no effect; `commit` carries out the plan that was previewed and
 * answers the report without `committed` and `planDigest`, which the package sets.
 */
export interface DestructiveHandler<Args, D, F> {
  readonly plan: (args: Args, context: OperationContext) => Effect.Effect<Plan<D>, F>;
  readonly commit: (
    args: Args,
    plan: Plan<D>,
    context: OperationContext,
  ) => Effect.Effect<Unset<D, "committed" | "planDigest"> | Answer<Unset<D, "committed" | "planDigest">>, F>;
}

// ---------------------------------------------------------------------------------------------------- operations

export interface OperationSpec<
  I extends z.ZodObject,
  O extends ReadonlyArray<AnyOutput>,
  E extends AnyDefinedError,
> {
  readonly operation: string;
  readonly summary: string;
  readonly effect: Effect_;
  /** Required for `write` and `destructive` (core 7.3). */
  readonly idempotency?: Idempotency;
  readonly effectNote?: string;
  /** Accepted work (core 9.1): the monitor and the reason of the step that waits on it. */
  readonly async?: { readonly monitor: string; readonly reason?: string };
  readonly input: I;
  readonly constraints?: ReadonlyArray<Constraint>;
  readonly validators?: ReadonlyArray<Validator<z.output<I>>>;
  readonly errors?: ReadonlyArray<E>;
  readonly outputs: O;
  /** Named schemas the output schemas refer to as `#/schemas/<Name>` (JSON Schema outputs). */
  readonly schemas?: Readonly<Record<string, JsonSchema>>;
  /** A CLI batch (binding-cli 7.5): its report output and the most items one batch takes. */
  readonly batch?: { readonly name: string; readonly schema: OutputSchema; readonly when?: string; readonly maxItems: number };
  /** `input.maxBytes` (core 12.5), default 65536. */
  readonly maxBytes?: number;
  readonly examples: ReadonlyArray<JsonObject>;
  /** `x-` members of the operation document (core 12.7.2). */
  readonly extensions?: Readonly<Record<`x-${string}`, Json>>;
  /** CLI text mode (binding-cli 3.1): `data` for a person; default indented JSON. An artifact returns its bytes. */
  readonly text?: (data: OutputData<O>) => string | Uint8Array;
}

/** A defined operation. */
export interface Operation<
  I extends z.ZodObject = z.ZodObject,
  O extends ReadonlyArray<AnyOutput> = ReadonlyArray<AnyOutput>,
  E extends AnyDefinedError = AnyDefinedError,
> {
  readonly spec: OperationSpec<I, O, E>;
  readonly handler:
    | Handler<z.output<I>, OutputData<O>, FailureOf<E> | CoreFailure, EventData<O>>
    | DestructiveHandler<z.output<I>, OutputData<O>, FailureOf<E> | CoreFailure>;
}

/** An operation of any input, outputs and errors. */
// biome-ignore lint/suspicious/noExplicitAny: the list of a tool's operations holds every shape
export type AnyOperation = Operation<any, any, any>;

/**
 * One operation (core 4, 12.5). A `destructive` operation takes `{ plan, commit }`; any other takes one handler.
 * The handler's error channel is the declared errors' failures and the core codes' (`CoreErrors`).
 */
export function defineOperation<
  const I extends z.ZodObject,
  const O extends ReadonlyArray<AnyOutput>,
  E extends AnyDefinedError = never,
>(
  spec: OperationSpec<I, O, E> & { readonly effect: "destructive" },
  handler: DestructiveHandler<z.output<I>, OutputData<O>, FailureOf<E> | CoreFailure>,
): Operation<I, O, E>;
export function defineOperation<
  const I extends z.ZodObject,
  const O extends ReadonlyArray<AnyOutput>,
  E extends AnyDefinedError = never,
>(
  spec: OperationSpec<I, O, E> & { readonly effect: "read" | "write" },
  handler: Handler<z.output<I>, OutputData<O>, FailureOf<E> | CoreFailure, EventData<O>>,
): Operation<I, O, E>;
export function defineOperation<
  const I extends z.ZodObject,
  const O extends ReadonlyArray<AnyOutput>,
  E extends AnyDefinedError = never,
>(
  spec: OperationSpec<I, O, E>,
  handler:
    | Handler<z.output<I>, OutputData<O>, FailureOf<E> | CoreFailure, EventData<O>>
    | DestructiveHandler<z.output<I>, OutputData<O>, FailureOf<E> | CoreFailure>,
): Operation<I, O, E> {
  if (!OPERATION_ID.test(spec.operation) || spec.operation.length > 64)
    throw new Error(`${spec.operation}: an operation id is lower-case words joined by _, at most 64 characters (core 4.1.1)`);
  const first = spec.operation.split("_")[0];
  if (first === "schema" || first === "skills")
    throw new Error(`${spec.operation}: the first words schema and skills are reserved (core 4.1.3)`);
  if ((spec.effect === "read") !== (spec.idempotency === undefined))
    throw new Error(`${spec.operation}: idempotency is declared exactly by write and destructive operations (core 7.3)`);
  if ((spec.effect === "destructive") !== (typeof handler === "object"))
    throw new Error(`${spec.operation}: a destructive operation takes { plan, commit }, any other one handler`);
  if (spec.effect === "destructive" && (!("commit" in spec.input.shape) || !("planDigest" in spec.input.shape)))
    throw new Error(`${spec.operation}: a destructive operation takes commit and planDigest (core 7.5.1)`);
  if (spec.outputs.length === 0) throw new Error(`${spec.operation}: an operation has at least one output`);
  if (spec.examples.length === 0) throw new Error(`${spec.operation}: an operation has at least one example (core 12.5)`);
  if (spec.outputs.filter((output) => output.kind === "stream").length > 1)
    throw new Error(`${spec.operation}: at most one stream output (core 12.5.4)`);
  if (spec.outputs.some((output) => output.kind === "stream") && "idempotencyKey" in spec.input.shape)
    throw new Error(`${spec.operation}: this package replays no stream; a stream operation takes no idempotencyKey`);
  if (spec.batch !== undefined && spec.effect === "destructive")
    throw new Error(`${spec.operation}: a destructive operation takes no batch (binding-cli 7.5.1)`);
  return { spec, handler };
}
