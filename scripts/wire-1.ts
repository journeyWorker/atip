/**
 * The wire shapes of atip/1 in zod (spec 6, 7, 9, 10, 13, 14): the envelope and its `meta`, the error object, the error
 * and warning registry rows, the `schema` answer and its eight documents, the guide, the batch report, the `--input`
 * document and the stream line. `schema/*.schema.json` in the repository stays the normative form (spec 1.4), for Rust
 * and every other language; these are the same shapes written once for TypeScript, member for member, and
 * `scripts/check.ts` holds them to the same verdict as those files on every example. They were
 * `packages/atip/src/wire.ts` up to `@journeykit/atip` 0.2; the package speaks atip/2 from 0.3, and the atip/1 checker
 * keeps them here.
 *
 * Each shape is built in two readings. {@link Wire} is the producer's: what a tool of the current minor prints, closed
 * (an unknown member is refused, `x-<name>` members where the JSON Schema has `patternProperties`) with every
 * completeness rule. {@link CallerWire} is a caller's of an earlier minor reading a later document (spec 15.6): every
 * object open, and the producer's obligations a caller's view can no longer meet once it leaves out what it does not
 * understand dropped (`minItems`, `contains` and the conditional `if`/`then`/`else` rules). Types, required members,
 * listed values, `uniqueItems`, `minProperties` and every `not` stay in both.
 *
 * A pattern is an ECMAScript regular expression with the `u` flag, as JSON Schema reads it.
 */
import { z } from "../packages/atip/node_modules/zod/index.js";

/** A JSON value's identity for `uniqueItems`: object members in name order, so `{a,b}` and `{b,a}` are one value. */
const identity = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(identity).join(",")}]`;
  if (typeof value === "object" && value !== null)
    return `{${Object.keys(value)
      .toSorted()
      .map((key) => `${JSON.stringify(key)}:${identity((value as Record<string, unknown>)[key])}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "undefined";
};

const has = (value: object, key: string): boolean => Object.hasOwn(value, key);
const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isInteger = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value);

/** A rule over one object: `undefined` when it holds, else what is wrong. */
type Rule = (value: Readonly<Record<string, unknown>>) => string | undefined;

const X_KEY = /^x-[a-z][a-z0-9-]*$/u;
const WORD = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/u;
const COMMAND_ID = /^[a-z][a-z0-9]*(-[a-z0-9]+)*( [a-z][a-z0-9]*(-[a-z0-9]+)*)*$/u;
const CODE = /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/u;
const SCHEMA_VERSION = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/u;
const CONTRACT_VERSION = /^1\.[1-9][0-9]*$/u;
const SCHEMA_NAME = /^[A-Za-z][A-Za-z0-9]*$/u;
const POINTER = /^(\/([^~]|~[01])*)*$/u;
const FIELD_PATH_10 = /^[A-Za-z_][A-Za-z0-9_]*(\[\])?(\.[A-Za-z_][A-Za-z0-9_]*(\[\])?)*$/u;
const FIELD_PATH_11 =
  /^([A-Za-z_][A-Za-z0-9_]*|\["(?:[^"\\\u0000]|\\["\\])*"\])(\[\])?((\.[A-Za-z_][A-Za-z0-9_]*|\["(?:[^"\\\u0000]|\\["\\])*"\])(\[\])?)*$/u;

/** The reserved flag-only options a document never names (spec 10.6). */
const RESERVED_FLAG_ONLY = ["json", "input", "commit", "plan-digest"];
const GROUP_RULES = ["atLeastOne", "exactlyOne", "atMostOne"];
const SINGLE_VALUED = ["string", "integer", "number", "path", "enum"];

const shapes = (reading: "producer" | "caller") => {
  const caller = reading === "caller";

  /** Pushes each problem of `rules` that holds on the parsed object as an issue at the object. */
  const checked = <T extends z.ZodType<Readonly<Record<string, unknown>>>>(
    schema: T,
    rules: ReadonlyArray<Rule>,
  ): T =>
    rules.length === 0
      ? schema
      : schema.check((context) => {
          for (const rule of rules) {
            const problem = rule(context.value);
            if (problem !== undefined)
              context.issues.push({ code: "custom", message: problem, input: context.value });
          }
        });

  /**
   * An object with these members, closed for a producer (`additionalProperties: false`; `x-<name>` members allowed
   * where the JSON Schema has `patternProperties`), open for a caller.
   */
  const object = <S extends z.ZodRawShape>(shape: S, extensions: "x-members" | "closed") => {
    const open = z.looseObject(shape);
    if (caller) return open;
    return open.check((context) => {
      const unknown = Object.keys(context.value).filter(
        (key) => !has(shape, key) && !(extensions === "x-members" && X_KEY.test(key)),
      );
      if (unknown.length > 0)
        context.issues.push({ code: "unrecognized_keys", keys: unknown, input: context.value });
    });
  };
  /** The conditional rules (`if`/`then`/`else`): a producer's obligations, which a caller's view drops. */
  const conditional = <T extends z.ZodType<Readonly<Record<string, unknown>>>>(
    schema: T,
    ...rules: ReadonlyArray<Rule>
  ): T => (caller ? schema : checked(schema, rules));
  /** Rules both readings keep (`dependentRequired`, `required`, `const`, `minProperties`). */
  const always = <T extends z.ZodType<Readonly<Record<string, unknown>>>>(
    schema: T,
    ...rules: ReadonlyArray<Rule>
  ): T => checked(schema, rules);
  /** An array with `minItems`, which a caller's view drops. */
  const many = <T extends z.ZodType>(item: T, minItems: number) =>
    caller ? z.array(item) : z.array(item).min(minItems);
  /** `uniqueItems`. */
  const unique = <T extends z.ZodArray<z.ZodType>>(array: T): T =>
    array.check((context) => {
      const seen = new Set<string>();
      for (const item of context.value) {
        const key = identity(item);
        if (seen.has(key)) {
          context.issues.push({
            code: "custom",
            message: `${key} is listed twice (uniqueItems)`,
            input: context.value,
          });
          return;
        }
        seen.add(key);
      }
    });

  const text = z.string().min(1);
  const pattern = (regex: RegExp) => z.string().regex(regex);
  /** A JSON Schema `integer`: any number without a fractional part (not only a safe integer). */
  const integer = (minimum: number) =>
    z.number().min(minimum).refine(Number.isInteger, { message: "expected an integer" });
  /** A present member of any JSON value (`{}` in a `required` list). */
  const present = z.custom<unknown>((value) => value !== undefined, { message: "required" });
  const jsonObject = z.record(z.string(), z.unknown());
  /** `type: ["string", "number", "boolean", "array", "object"]`: any JSON value but null. */
  const notNull = z.union([z.string(), z.number(), z.boolean(), z.array(z.unknown()), jsonObject]);

  // ------------------------------------------------------------------------------------------------ error object

  const code = pattern(CODE);
  const reason = pattern(CODE);
  const errorDetail = object(
    {
      code,
      reason: reason.optional(),
      message: text,
      hint: text.optional(),
      field: text.optional(),
      expected: many(z.string(), 1).optional(),
      received: notNull.optional(),
      suggestions: many(z.string(), 1).optional(),
    },
    "x-members",
  );
  /** The error object (spec 7, `error.schema.json`). */
  const errorObject = object(
    {
      code,
      reason: reason.optional(),
      message: text,
      retryable: z.boolean(),
      hint: text.optional(),
      field: text.optional(),
      expected: many(z.string(), 1).optional(),
      received: notNull.optional(),
      suggestions: many(z.string(), 1).optional(),
      details: many(errorDetail, 2).optional(),
    },
    "x-members",
  );

  // ------------------------------------------------------------------------------------------------ envelope

  const schemaVersion = pattern(SCHEMA_VERSION);
  /** A field path (Annex F1): the 1.0 grammar, or since 1.1 one with bracketed keys. */
  const fieldPath = z
    .string()
    .refine((path) => FIELD_PATH_10.test(path) || FIELD_PATH_11.test(path), {
      message: "is not a field path (Annex F1)",
    });
  const nextStep = object(
    { command: text, argv: many(z.string(), 1), reason: text.optional() },
    "x-members",
  );
  const warning = object({ code, message: text, field: text.optional() }, "closed");
  const page = object(
    { returned: integer(0), nextCursor: text.optional(), total: integer(0).optional() },
    "closed",
  );
  const truncated = object(
    {
      path: pattern(POINTER),
      kept: integer(0),
      total: integer(0).optional(),
      bytes: integer(0).optional(),
      maxBytes: integer(0).optional(),
    },
    "closed",
  );
  const metaShape = {
    command: pattern(COMMAND_ID).optional(),
    contract: z.literal("atip/1").optional(),
    contractVersion: pattern(CONTRACT_VERSION).optional(),
    schemaVersion,
    tool: pattern(WORD),
    toolVersion: text,
    output: pattern(SCHEMA_NAME).optional(),
    context: z
      .record(
        pattern(/^([a-z][a-zA-Z0-9]*|x-[a-z][a-z0-9-]*)$/u),
        z.custom<unknown>((value) => value !== null && value !== undefined, {
          message: "a context value is never null",
        }),
      )
      .optional(),
    next: z.array(nextStep).optional(),
    warnings: many(warning, 1).optional(),
    coverage: jsonObject.optional(),
    page: page.optional(),
    fields: unique(many(fieldPath, 1)).optional(),
    truncated: truncated.optional(),
  };
  /** `meta` (spec 6.6): `contractVersion` comes with `contract` (`dependentRequired`). */
  const meta = always(object(metaShape, "x-members"), (value) =>
    has(value, "contractVersion") && !has(value, "contract")
      ? "contractVersion is set without contract"
      : undefined,
  );
  const success = object({ ok: z.literal(true), data: present, meta }, "closed");
  const failure = object(
    { ok: z.literal(false), error: errorObject, data: present.optional(), meta },
    "closed",
  );
  /** The envelope (spec 6): a success or a failure, by `ok`. */
  const envelope = z.discriminatedUnion("ok", [success, failure]);

  // ------------------------------------------------------------------------------------------------ registries

  const reasonEntry = object({ reason, meaning: text, fix: text }, "x-members");
  /** One row of the error registry (spec 7.4). */
  const registryEntry = object(
    {
      code,
      exit: z.union([z.literal(1), z.literal(2)]),
      retryable: z.boolean(),
      meaning: text,
      fix: text,
      reasons: many(reasonEntry, 1).optional(),
    },
    "x-members",
  );
  /** One row of the warning registry (spec 7.5.2). */
  const warningEntry = object({ code, meaning: text, fix: text }, "x-members");

  // ------------------------------------------------------------------------------------------------ guide

  /** The data of `skills show --json` (spec 14.1). */
  const guide = object(
    {
      name: pattern(WORD),
      text,
      guides: unique(many(pattern(WORD), 1)),
      full: z.boolean().optional(),
    },
    "x-members",
  );

  // ------------------------------------------------------------------------------------------------ --input

  /** One argument value: never null at this level (spec 9.7.2, 10.5). */
  const argumentValue = notNull;
  /** One `--input` document (spec 10.4-10.6): camelCase keys, `operands`, no reserved flag-only option. */
  const inputDocumentObject = z
    .object({ operands: many(argumentValue, 1).optional() })
    .catchall(argumentValue)
    .check((context) => {
      for (const key of Object.keys(context.value)) {
        const camel = /^[a-z][a-zA-Z0-9]*$/u.test(key);
        const reserved = ["json", "input", "commit", "planDigest"].includes(key);
        if (!camel || reserved)
          context.issues.push({
            code: "custom",
            message: `${key} is ${camel ? "a reserved flag-only option" : "no camelCase option name"}`,
            input: context.value,
            path: [key],
          });
      }
    });
  /** What every `--input` value parses to: one document, or a non-empty batch of them. */
  const inputDocument = z.union([inputDocumentObject, many(inputDocumentObject, 1)]);

  // ------------------------------------------------------------------------------------------------ batch report

  const batchItem = conditional(
    object(
      {
        index: integer(0),
        status: z.enum(["written", "unchanged", "failed", "skipped"]),
        data: present.optional(),
        error: errorObject.optional(),
      },
      "closed",
    ),
    (item) => {
      const data = has(item, "data");
      const error = has(item, "error");
      switch (item["status"]) {
        case "written":
        case "unchanged":
          return data && !error ? undefined : `a ${item["status"]} item has data and no error`;
        case "failed":
          return error && !data ? undefined : "a failed item has an error and no data";
        default:
          return data || error ? "a skipped item has neither data nor an error" : undefined;
      }
    },
  );
  /** The data every batch output shares (spec 10.11). */
  const batchReport = object({ items: many(batchItem, 1) }, "closed");

  // ------------------------------------------------------------------------------------------------ stream line

  const streamStart = object(
    {
      type: z.literal("start"),
      contract: z.literal("atip/1"),
      contractVersion: pattern(CONTRACT_VERSION).optional(),
      tool: pattern(WORD),
      toolVersion: text,
      command: pattern(COMMAND_ID),
      schemaVersion,
      output: pattern(SCHEMA_NAME).optional(),
    },
    "x-members",
  );
  const streamEvent = object({ type: z.literal("event"), data: present }, "x-members");
  const streamEnd = object({ type: z.literal("end"), result: envelope }, "closed");
  /** One NDJSON line of a stream (spec 13). */
  const streamLine = z.discriminatedUnion("type", [streamStart, streamEvent, streamEnd]);

  // ------------------------------------------------------------------------------------------------ self-description

  const word = pattern(WORD);
  const commandId = pattern(COMMAND_ID);
  const path = many(word, 1);
  const effect = z.enum(["read", "write", "destructive"]);
  const idempotency = z.enum(["replay-safe", "content-keyed", "appends", "once"]);
  const valueName = pattern(/^[A-Z0-9_|:=@.-]*[A-Z][A-Z0-9_|:=@.-]*$/u);
  /** An option's long name: lower kebab case, never `<noun>-id`. */
  const optionName = word.refine((name) => !/-id$/u.test(name), {
    message: "an option name never ends in -id",
  });
  const schemaRef = pattern(/^#\/schemas\/[A-Za-z][A-Za-z0-9]*$/u);
  const possibleValues = unique(many(z.string(), 1));
  const scalar = z.union([z.null(), z.boolean(), z.number(), z.string()]);
  const jsonType = z.enum(["null", "boolean", "object", "array", "number", "string", "integer"]);

  /** A node of the interoperable domain profile (Annex V1). */
  const domainNode: z.ZodType<Readonly<Record<string, unknown>>> = z.lazy(() =>
    object(
      {
        minimum: z.number().optional(),
        maximum: z.number().optional(),
        exclusiveMinimum: z.number().optional(),
        exclusiveMaximum: z.number().optional(),
        multipleOf: z.number().gt(0).optional(),
        minLength: integer(0).optional(),
        maxLength: integer(0).optional(),
        pattern: pattern(/^\^.*\$$/u).optional(),
        type: z.union([jsonType, unique(many(jsonType, 1))]).optional(),
        enum: unique(many(scalar, 1)).optional(),
        const: scalar.optional(),
        properties: z.record(z.string(), domainNode).optional(),
        required: unique(z.array(z.string())).optional(),
        additionalProperties: z.union([z.boolean(), domainNode]).optional(),
        items: domainNode.optional(),
        title: z.string().optional(),
        description: z.string().optional(),
        $comment: z.string().optional(),
        format: z.string().optional(),
      },
      "closed",
    ),
  );
  const domain = always(domainNode, (node) =>
    Object.keys(node).length === 0 ? "a domain has at least one keyword" : undefined,
  );

  /** `default` as `defaultInteger`, `defaultNumber` or `defaultString` allows it: null, one value or a list. */
  const typedAs =
    (one: (value: unknown) => boolean, what: string) =>
    (value: unknown): string | undefined =>
      value === null || one(value) || (Array.isArray(value) && value.every(one))
        ? undefined
        : `default is not null, ${what} or a list of them`;
  const defaultInteger = typedAs(isInteger, "an integer");
  const defaultNumber = typedAs((value) => typeof value === "number", "a number");
  const defaultString = typedAs((value) => typeof value === "string", "a string");

  /** `enumNeedsValues`: an enum lists its values, nothing else does. */
  const enumNeedsValues: Rule = (argument) =>
    has(argument, "valueType") && argument["valueType"] === "enum"
      ? has(argument, "possibleValues")
        ? undefined
        : "an enum lists possibleValues"
      : has(argument, "possibleValues")
        ? "possibleValues is for an enum only"
        : undefined;
  /** `requiredHasNoDefault`. */
  const requiredHasNoDefault: Rule = (argument) =>
    has(argument, "required") &&
    argument["required"] === true &&
    has(argument, "default") &&
    argument["default"] !== null
      ? "a required argument has no default"
      : undefined;
  /** `typedDefault`: the default is of the argument's valueType. */
  const typedDefault: Rule = (argument) => {
    if (!has(argument, "default")) return undefined;
    const value = argument["default"];
    const type = has(argument, "valueType") ? argument["valueType"] : undefined;
    if (type === "integer") return defaultInteger(value);
    if (type === "number") return defaultNumber(value);
    if (type === undefined || type === "string" || type === "path" || type === "enum")
      return defaultString(value);
    return undefined;
  };
  /** A rule on `default` when the argument has one. */
  const onDefault =
    (holds: (value: unknown) => boolean, problem: string): Rule =>
    (argument) =>
      has(argument, "default") && !holds(argument["default"]) ? problem : undefined;
  const listOrNull = (value: unknown) => value === null || Array.isArray(value);
  const notList = (value: unknown) => !Array.isArray(value);

  const operand = conditional(
    object(
      {
        name: word,
        valueName: valueName.optional(),
        valueType: z.enum(["string", "integer", "number", "path", "enum", "json"]).optional(),
        possibleValues: possibleValues.optional(),
        required: z.boolean().optional(),
        variadic: z.boolean().optional(),
        default: present.optional(),
        defaultNote: text.optional(),
        domain: domain.optional(),
        help: text,
      },
      "x-members",
    ),
    enumNeedsValues,
    requiredHasNoDefault,
    typedDefault,
    (argument) =>
      has(argument, "variadic") && argument["variadic"] === true
        ? onDefault(listOrNull, "a variadic operand's default is a list or null")(argument)
        : argument["valueType"] !== "json"
          ? onDefault(notList, "a single operand's default is no list")(argument)
          : undefined,
  );

  const option = conditional(
    object(
      {
        name: optionName,
        short: pattern(/^[a-zA-Z]$/u).optional(),
        valueName: valueName.optional(),
        valueType: z
          .enum(["switch", "count", "string", "integer", "number", "path", "enum", "json"])
          .optional(),
        possibleValues: possibleValues.optional(),
        required: z.boolean().optional(),
        repeatable: z.boolean().optional(),
        default: present.optional(),
        defaultNote: text.optional(),
        domain: domain.optional(),
        env: pattern(/^[A-Z][A-Z0-9_]*$/u).optional(),
        flagOnly: z.boolean().optional(),
        commaList: z.boolean().optional(),
        help: text,
      },
      "x-members",
    ),
    (argument) =>
      has(argument, "commaList") &&
      argument["commaList"] === true &&
      !(
        argument["repeatable"] === true &&
        (!has(argument, "valueType") || SINGLE_VALUED.includes(String(argument["valueType"])))
      )
        ? "a comma list is a repeatable string, integer, number, path or enum option"
        : undefined,
    (argument) =>
      (argument["valueType"] === "switch" || argument["valueType"] === "count") &&
      (has(argument, "valueName") || has(argument, "possibleValues"))
        ? `a ${String(argument["valueType"])} has no valueName and no possibleValues`
        : undefined,
    (argument) =>
      argument["valueType"] === "switch" &&
      ((has(argument, "required") && argument["required"] !== false) ||
        (has(argument, "repeatable") && argument["repeatable"] !== false) ||
        (has(argument, "default") && argument["default"] !== false))
        ? "a switch is not required, not repeatable and defaults to false"
        : undefined,
    (argument) =>
      argument["valueType"] === "count" &&
      ((has(argument, "required") && argument["required"] !== false) ||
        (has(argument, "repeatable") && argument["repeatable"] !== true) ||
        (has(argument, "default") && !(isInteger(argument["default"]) && argument["default"] >= 0)))
        ? "a count is not required, is repeatable and defaults to a non-negative integer"
        : undefined,
    enumNeedsValues,
    requiredHasNoDefault,
    typedDefault,
    (argument) =>
      has(argument, "repeatable") &&
      argument["repeatable"] === true &&
      argument["valueType"] !== "switch" &&
      argument["valueType"] !== "count"
        ? onDefault(listOrNull, "a repeatable option's default is a list or null")(argument)
        : undefined,
    (argument) =>
      (!has(argument, "valueType") || SINGLE_VALUED.includes(String(argument["valueType"]))) &&
      (!has(argument, "repeatable") || argument["repeatable"] === false)
        ? onDefault(notList, "a single-valued option's default is no list")(argument)
        : undefined,
    (argument) =>
      RESERVED_FLAG_ONLY.includes(String(argument["name"])) && argument["flagOnly"] !== true
        ? `--${String(argument["name"])} is flag-only`
        : undefined,
  );

  const validator = object(
    {
      arguments: unique(many(word, 1)),
      code,
      description: text,
      rejects: many(text, 1).optional(),
    },
    "x-members",
  );

  const constraint = conditional(
    object(
      {
        rule: z.enum(["atLeastOne", "exactlyOne", "atMostOne", "requires", "forbids"]),
        names: unique(many(word, 2)).optional(),
        if: object(
          {
            name: word,
            in: unique(many(z.union([z.string(), z.number()]), 1)).optional(),
          },
          "closed",
        ).optional(),
        then: unique(many(word, 1)).optional(),
        code: code.optional(),
        help: text.optional(),
      },
      "x-members",
    ),
    (rule) =>
      GROUP_RULES.includes(String(rule["rule"]))
        ? has(rule, "names") && !has(rule, "if") && !has(rule, "then")
          ? undefined
          : `${String(rule["rule"])} has names and neither if nor then`
        : has(rule, "if") && has(rule, "then") && !has(rule, "names")
          ? undefined
          : `${String(rule["rule"])} has if and then and no names`,
  );

  const fieldPaths = unique(z.array(fieldPath));
  const output = conditional(
    object(
      {
        kind: z.enum(["report", "artifact", "stream"]).optional(),
        schemaRef,
        schemaVersion: schemaVersion.optional(),
        mediaType: pattern(/^[a-z]+\/[a-zA-Z0-9.+-]+$/u).optional(),
        eventRef: schemaRef.optional(),
        batch: z.boolean().optional(),
        when: text.optional(),
        fields: object(
          {
            records: pattern(POINTER),
            paths: unique(many(fieldPath, 1)),
            keep: fieldPaths.optional(),
            default: unique(many(fieldPath, 1)).optional(),
          },
          "closed",
        ).optional(),
      },
      "x-members",
    ),
    (entry) =>
      entry["kind"] === "artifact" && !(has(entry, "mediaType") && !has(entry, "eventRef"))
        ? "an artifact has a mediaType and no eventRef"
        : undefined,
    (entry) =>
      entry["kind"] === "stream" &&
      !(entry["mediaType"] === "application/x-ndjson" && has(entry, "eventRef"))
        ? "a stream has the mediaType application/x-ndjson and an eventRef"
        : undefined,
    (entry) =>
      entry["kind"] !== "artifact" &&
      entry["kind"] !== "stream" &&
      (has(entry, "mediaType") || has(entry, "eventRef"))
        ? "only an artifact or a stream has a mediaType or an eventRef"
        : undefined,
  );

  const input = conditional(
    object(
      {
        option: z.literal("--input").optional(),
        schemaRef: schemaRef.optional(),
        argumentsRef: schemaRef.optional(),
        batch: z.boolean().optional(),
        maxBytes: integer(1),
        maxItems: integer(1).optional(),
        example: inputDocumentObject,
      },
      "closed",
    ),
    (entry) =>
      entry["batch"] === true
        ? has(entry, "maxItems")
          ? undefined
          : "a batch input has maxItems"
        : has(entry, "maxItems")
          ? "maxItems is for a batch input only"
          : undefined,
  );

  /** JSON Schemas keyed by name (`#/schemas/X` resolves against it). */
  const schemaMap = always(
    z.record(pattern(SCHEMA_NAME), z.union([jsonObject, z.boolean()])),
    (map) => (Object.keys(map).length === 0 ? "holds at least one schema" : undefined),
  );

  const treeEntry = conditional(
    object(
      {
        command: commandId,
        path: path.optional(),
        kind: z.enum(["group", "command"]).optional(),
        summary: text,
        effect: effect.optional(),
      },
      "x-members",
    ),
    (entry) =>
      entry["kind"] === "group"
        ? has(entry, "effect")
          ? "a group has no effect"
          : undefined
        : has(entry, "effect")
          ? undefined
          : "a command entry has an effect",
  );

  const tree = conditional(
    object(
      {
        kind: z.literal("tree"),
        level: z.enum(["L1", "L2"]),
        pathShape: unique(many(pattern(WORD), 1)).optional(),
        options: many(option, 1).optional(),
        query: text.optional(),
        commands: z.array(treeEntry),
      },
      "x-members",
    ),
    (value) =>
      !has(value, "query") && Array.isArray(value["commands"]) && value["commands"].length === 0
        ? "a tree lists at least one command"
        : undefined,
  );
  const group = object(
    {
      kind: z.literal("group"),
      command: commandId,
      path: path.optional(),
      summary: text,
      commands: many(treeEntry, 1),
    },
    "x-members",
  );
  const errors = object({ kind: z.literal("errors"), errors: many(registryEntry, 1) }, "closed");
  const error = object({ kind: z.literal("error"), error: registryEntry }, "closed");
  const warnings = object(
    { kind: z.literal("warnings"), warnings: many(warningEntry, 1) },
    "closed",
  );
  const warningOne = object({ kind: z.literal("warning"), warning: warningEntry }, "closed");
  const schemas = object(
    {
      kind: z.literal("schemas"),
      command: commandId,
      schemas: schemaMap,
      rejects: z.array(many(text, 1)).optional(),
    },
    "closed",
  );

  const command = conditional(
    object(
      {
        kind: z.literal("command"),
        command: commandId,
        path: path.optional(),
        summary: text,
        effect,
        idempotency: idempotency.optional(),
        effectNote: text.optional(),
        async: z.boolean().optional(),
        operands: z.array(operand).optional(),
        options: z.array(z.union([option, optionName])).optional(),
        constraints: many(constraint, 1).optional(),
        validators: many(validator, 1).optional(),
        errors: unique(many(code, 1)).optional(),
        outputs: many(output, 1),
        input: input.optional(),
        examples: many(text, 1),
        schemas: schemaMap.optional(),
      },
      "x-members",
    ),
    (document) =>
      document["effect"] === "read"
        ? has(document, "idempotency")
          ? "a read has no idempotency"
          : undefined
        : has(document, "idempotency")
          ? undefined
          : `a ${String(document["effect"])} command has an idempotency`,
    (document) => {
      const declared = document["input"];
      const batch = !isObject(declared) || declared["batch"] === true;
      const outputs = Array.isArray(document["outputs"]) ? document["outputs"] : [];
      const listed = outputs.some((entry) => isObject(entry) && entry["batch"] === true);
      if (batch && has(document, "input") && !listed) return "a batch input has a batch output";
      if (!(batch && has(document, "input")) && listed) return "a batch output needs input.batch";
      return undefined;
    },
    (document) =>
      document["async"] === true && document["effect"] === "read"
        ? "an async command is a write or a destructive command"
        : undefined,
  );

  /** The eight documents of a `schema` answer (spec 9), by `kind`. */
  const documents = {
    tree,
    group,
    command,
    errors,
    error,
    warnings,
    warning: warningOne,
    schemas,
  };
  const selfDescription = z.discriminatedUnion("kind", [
    tree,
    group,
    command,
    errors,
    error,
    warnings,
    warningOne,
    schemas,
  ]);
  /** A `schema` answer (spec 9): a success envelope of `schema`, its `contract` set, its data one of the eight documents. */
  const schemaAnswer = object(
    {
      ok: z.literal(true),
      data: selfDescription,
      meta: always(meta, (value) =>
        value["command"] !== "schema"
          ? "meta.command is schema"
          : has(value, "contract")
            ? undefined
            : "a schema answer sets meta.contract",
      ),
    },
    "closed",
  );

  return {
    envelope,
    success,
    failure,
    meta,
    nextStep,
    warning,
    page,
    truncated,
    fieldPath,
    errorObject,
    errorDetail,
    registryEntry,
    reasonEntry,
    warningEntry,
    guide,
    inputDocument,
    inputDocumentObject,
    batchReport,
    batchItem,
    streamLine,
    streamStart,
    streamEvent,
    streamEnd,
    schemaAnswer,
    selfDescription,
    documents,
    option,
    operand,
    domain,
  };
};

/** The shapes as a tool of the current minor prints them: closed, every rule held. */
export const Wire = shapes("producer");

/** The shapes as a caller reads a document of a later minor (spec 15.6): open, without the producer's obligations. */
export const CallerWire = shapes("caller");

/** One step of `meta.next` (spec 6.8). */
export type NextStep = z.output<typeof Wire.nextStep>;
/** `meta` (spec 6.6). */
export type Meta = z.output<typeof Wire.meta>;
/** Paging (spec 6.9). */
export type Page = z.output<typeof Wire.page>;
/** An answer cut by size (spec 6.9). */
export type Truncated = z.output<typeof Wire.truncated>;
/** The error object (spec 7.1). */
export type ErrorObject = z.output<typeof Wire.errorObject>;
/** One row of the error registry (spec 7.4). */
export type RegistryEntry = z.output<typeof Wire.registryEntry>;
/** A reason registered under a code (spec 7.6). */
export type ReasonEntry = z.output<typeof Wire.reasonEntry>;
/** One row of the warning registry (spec 7.5.2). */
export type WarningEntry = z.output<typeof Wire.warningEntry>;

/** One problem a zod schema found: an RFC 6901 pointer into the value, and what is wrong there. */
export interface Problem {
  readonly pointer: string;
  readonly message: string;
}

const escapeSegment = (segment: PropertyKey): string =>
  String(segment).replaceAll("~", "~0").replaceAll("/", "~1");

/**
 * A union's branch that says why the value fails: one the value's type matched (an issue below the branch's root, or
 * one that is no type mismatch), else the first; among those, the one with the fewest issues.
 */
const branchOf = (
  branches: ReadonlyArray<ReadonlyArray<z.core.$ZodIssue>>,
): ReadonlyArray<z.core.$ZodIssue> => {
  const matched = branches.filter((issues) =>
    issues.some((issue) => issue.path.length > 0 || issue.code !== "invalid_type"),
  );
  const candidates = matched.length > 0 ? matched : branches.slice(0, 1);
  return candidates.reduce((best, issues) => (issues.length < best.length ? issues : best));
};

/**
 * Zod's issues as problems, each with its pointer under `prefix` (`/operands`): a union that no branch accepts is
 * reported by the branch that explains it ({@link branchOf}), not as "invalid input"; an unknown member is reported at
 * the member, one problem each.
 */
export const problemsOf = (
  issues: ReadonlyArray<z.core.$ZodIssue>,
  prefix = "",
): ReadonlyArray<Problem> =>
  issues.flatMap((issue) => {
    const pointer = `${prefix}${issue.path.map((segment) => `/${escapeSegment(segment)}`).join("")}`;
    if (issue.code === "invalid_union" && issue.errors.length > 0)
      return problemsOf(branchOf(issue.errors), pointer);
    if (issue.code === "unrecognized_keys")
      return issue.keys.map((key) => ({
        pointer: `${pointer}/${escapeSegment(key)}`,
        message: `${key} is not a member here`,
      }));
    return [{ pointer, message: issue.message }];
  });

/** Why `value` is not of the wire shape `schema`, one line per problem (`/pointer message`); empty when it is. */
export const wireProblems = (schema: z.ZodType, value: unknown): ReadonlyArray<string> => {
  const parsed = schema.safeParse(value);
  return parsed.success
    ? []
    : problemsOf(parsed.error.issues).map(
        (problem) => `${problem.pointer === "" ? "/" : problem.pointer} ${problem.message}`,
      );
};
