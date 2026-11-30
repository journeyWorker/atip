/**
 * The argument records of a declaration (approaches/typescript.md §3.3): each field's valueType, `required`,
 * `repeatable`, typed `default` and `domain` are read from its JSON Schema (`z.toJSONSchema`, the `input` reading) and
 * its metadata (`.meta`). A check the JSON Schema cannot show (a `.refine` predicate, a string format such as
 * `.email()`, a `.trim()`) is found among the schema's zod checks: a check outside the domain profile (spec 9.7.4, Annex
 * V1) is a build error, since a caller could not learn it from the description; it belongs in the command's validators.
 */
import { z } from "zod";
import type { AnyOperand } from "./argument.ts";
import {
  type Domain,
  type OperandDescription,
  type OptionDescription,
  optionName,
  type ValueType,
} from "./description.ts";
import {
  isJsonObject,
  type Json,
  type JsonObject,
  type JsonSchemaDocument,
  jsonSchemaOf,
} from "./json.ts";
import { CONTRACT_VERSION } from "./envelope.ts";
import { patternOfSource, patternProblem } from "./pattern.ts";
import { COMMA_LIST_TYPES } from "./rules-16.ts";

/** A field of an input object. */
export type FieldSchema = z.ZodType;

/** The fields of an input object (its `shape`). */
export type InputFields = { readonly [key: string]: FieldSchema };

/**
 * The zod checks whose JSON Schema keywords are the domain profile (spec 9.7.4, Annex V1): bounds, `multipleOf`, an
 * integer format, lengths. A `regex` is one too, with the `u` flag (below).
 */
const PROFILE_CHECKS: ReadonlySet<string> = new Set([
  "greater_than",
  "less_than",
  "multiple_of",
  "number_format",
  "min_length",
  "max_length",
  "length_equals",
]);

const NUMERIC_KEYWORDS = [
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
] as const;
const STRING_KEYWORDS = ["minLength", "maxLength", "pattern"] as const;
const STRUCTURAL_KEYWORDS = [
  "type",
  "enum",
  "const",
  "properties",
  "required",
  "additionalProperties",
  "items",
] as const;
/** Annotations a JSON Schema node may carry that say nothing about the value. */
const ANNOTATION_KEYWORDS: ReadonlySet<string> = new Set([
  "title",
  "description",
  "$comment",
  "format",
  "default",
  "examples",
]);
const LOWER_BOUNDS: ReadonlySet<string> = new Set([
  "minimum",
  "exclusiveMinimum",
  "minLength",
  "minItems",
]);
const UPPER_BOUNDS: ReadonlySet<string> = new Set([
  "maximum",
  "exclusiveMaximum",
  "maxLength",
  "maxItems",
]);
/** The zod definitions that wrap one schema without changing its values' JSON Schema: their metadata stacks. */
const WRAPPERS: ReadonlySet<string> = new Set([
  "optional",
  "default",
  "prefault",
  "nonoptional",
  "readonly",
  "catch",
]);

/** A derivation's result: its value, or why the declaration cannot be described. */
export type Derived<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly problems: ReadonlyArray<string> };

const failed = (...problems: ReadonlyArray<string>): Derived<never> => ({ ok: false, problems });

/** The metadata an argument reads (`.meta`), the zod registry's. */
type Annotations = z.core.GlobalMeta;

/**
 * A field's metadata through its wrappers (`.optional()`, `.default()`, …) and a pipe's input: `.meta()` before or
 * after them is the field's, the outer one winning a key both give.
 */
export const annotationsOf = (schema: z.core.$ZodType): Annotations => {
  const chain: Array<Annotations> = [];
  let current: z.core.$ZodType | undefined = schema;
  while (current !== undefined) {
    chain.push(z.globalRegistry.get(current) ?? {});
    const def: z.core.$ZodTypeDef & {
      readonly innerType?: z.core.$ZodType;
      readonly in?: z.core.$ZodType;
    } = current._zod.def;
    current = WRAPPERS.has(def.type) ? def.innerType : def.type === "pipe" ? def.in : undefined;
  }
  return Object.assign({}, ...chain.toReversed());
};

const isSchema = (value: unknown): value is z.core.$ZodType =>
  typeof value === "object" && value !== null && "_zod" in value;

/** The schemas a definition holds (an object's members, an array's element, a union's branches, a wrapper's inner, …). */
const childrenOf = (def: z.core.$ZodTypeDef): ReadonlyArray<z.core.$ZodType> =>
  Object.entries(def).flatMap(([key, value]) => {
    if (key === "getter" && typeof value === "function") {
      const target: unknown = value();
      return isSchema(target) ? [target] : [];
    }
    if (isSchema(value)) return [value];
    if (Array.isArray(value)) return value.filter(isSchema);
    if (key === "shape" && typeof value === "object" && value !== null)
      return Object.values(value).filter(isSchema);
    return [];
  });

/** A check's definition, as zod keeps it (a schema such as `z.int()` is one too). */
interface CheckDefinition {
  readonly check: string;
  readonly format?: string | undefined;
  readonly pattern?: RegExp | undefined;
}

/** Every check in a schema and the schemas it holds, each schema once. */
const checksOf = (
  schema: z.core.$ZodType,
  seen: Set<z.core.$ZodType> = new Set(),
): ReadonlyArray<CheckDefinition> => {
  if (seen.has(schema)) return [];
  seen.add(schema);
  const def: z.core.$ZodTypeDef & Partial<CheckDefinition> = schema._zod.def;
  const own: ReadonlyArray<CheckDefinition> = (def.checks ?? []).map((check) => check._zod.def);
  return [
    ...(def.check === undefined
      ? []
      : [{ check: def.check, format: def.format, pattern: def.pattern }]),
    ...own,
    ...childrenOf(def).flatMap((child) => checksOf(child, seen)),
  ];
};

/**
 * The checks of a schema outside the profile: one the JSON Schema does not show (a predicate, a string format, a
 * transformation in place), or a pattern whose RegExp has a flag other than `u`, which JSON Schema reads patterns with.
 */
const checkProblems = (schema: z.core.$ZodType): ReadonlyArray<string> =>
  checksOf(schema).flatMap((check): ReadonlyArray<string> => {
    if (PROFILE_CHECKS.has(check.check)) return [];
    if (check.check === "string_format" && check.format === "regex")
      return check.pattern?.flags === "u"
        ? []
        : [
            `z.string().regex needs a RegExp with the u flag and no other (got /${check.pattern?.source ?? ""}/${check.pattern?.flags ?? ""}): JSON Schema reads patterns with it`,
          ];
    const name =
      check.check === "custom"
        ? "(a predicate)"
        : check.check === "string_format"
          ? `${check.format ?? "string_format"} (a string format)`
          : check.check;
    return [
      `the check ${name} is outside the domain profile (spec 9.7.4, Annex V1): declare it as one of the command's validators`,
    ];
  });

/** One JSON Schema node with its `$ref` resolved and its `allOf` folded in, bounds tightened. */
const flatten = (node: Json, definitions: JsonObject): Derived<JsonObject> => {
  if (!isJsonObject(node))
    return failed(`a JSON Schema node is not an object: ${JSON.stringify(node)}`);
  const reference = node["$ref"];
  if (typeof reference === "string") {
    const target = definitions[reference.replace(/^#\/\$defs\//, "")];
    if (target === undefined) return failed(`unresolved ${reference}`);
    const { $ref: _, ...siblings } = node;
    const resolved = flatten(target, definitions);
    return resolved.ok ? flatten({ ...resolved.value, ...siblings }, definitions) : resolved;
  }
  const { allOf, ...rest } = node;
  if (allOf === undefined) return { ok: true, value: rest };
  if (!Array.isArray(allOf)) return failed(`allOf is not an array: ${JSON.stringify(allOf)}`);
  const merged: Record<string, Json> = { ...rest };
  for (const part of allOf) {
    const flat = flatten(part, definitions);
    if (!flat.ok) return flat;
    for (const [key, value] of Object.entries(flat.value)) {
      const known = merged[key];
      if (known === undefined || ANNOTATION_KEYWORDS.has(key)) merged[key] = value;
      else if (typeof known === "number" && typeof value === "number" && LOWER_BOUNDS.has(key))
        merged[key] = Math.max(known, value);
      else if (typeof known === "number" && typeof value === "number" && UPPER_BOUNDS.has(key))
        merged[key] = Math.min(known, value);
      else if (JSON.stringify(known) !== JSON.stringify(value))
        return failed(
          `two different ${key} (${JSON.stringify(known)}, ${JSON.stringify(value)}) on one value`,
        );
    }
  }
  return { ok: true, value: merged };
};

/** What one value of an argument is: its valueType, its enum and its domain. */
interface ValueKind {
  readonly valueType: Exclude<ValueType, "count">;
  readonly possibleValues?: ReadonlyArray<string>;
  readonly domain?: Domain;
}

const pick = (node: JsonObject, keywords: ReadonlyArray<string>) =>
  Object.fromEntries(
    keywords.flatMap((key) => {
      const value = node[key];
      return value === undefined ? [] : [[key, value] as const];
    }),
  );

/**
 * A `json` domain with every object's other members stated (`additionalProperties`): a zod object that strips them,
 * which zod's `input` reading leaves unsaid, or a loose one (`{}`), says `true`; a strict one keeps `false`.
 */
const statedMembers = (node: Json): Json => {
  if (Array.isArray(node)) return node.map(statedMembers);
  if (!isJsonObject(node)) return node;
  const stated = Object.fromEntries(
    Object.entries(node).map(([key, value]) => [
      key,
      key === "additionalProperties" && JSON.stringify(value) === "{}"
        ? true
        : key === "properties" && isJsonObject(value)
          ? Object.fromEntries(
              Object.entries(value).map(([name, child]) => [name, statedMembers(child)]),
            )
          : key === "items" || key === "additionalProperties"
            ? statedMembers(value)
            : value,
    ]),
  );
  return stated["type"] === "object" && stated["additionalProperties"] === undefined
    ? { ...stated, additionalProperties: true }
    : stated;
};

/** The keywords of a `json` domain that are not its own profile's, recursively (Annex V1). */
const jsonDomainProblems = (node: Json, at: string): ReadonlyArray<string> => {
  if (typeof node === "boolean") return [];
  if (!isJsonObject(node)) return [`${at} is not a schema`];
  const allowed = new Set<string>([
    ...NUMERIC_KEYWORDS,
    ...STRING_KEYWORDS,
    ...STRUCTURAL_KEYWORDS,
    ...ANNOTATION_KEYWORDS,
  ]);
  const own = Object.keys(node)
    .filter((key) => !allowed.has(key))
    .map((key) => `${at}: ${key} is outside the json domain profile`);
  const properties = node["properties"];
  const nested = [
    ...(properties !== undefined && isJsonObject(properties)
      ? Object.entries(properties).flatMap(([key, value]) =>
          jsonDomainProblems(value, `${at}.properties.${key}`),
        )
      : []),
    ...(node["items"] === undefined ? [] : jsonDomainProblems(node["items"], `${at}.items`)),
    ...(node["additionalProperties"] === undefined
      ? []
      : jsonDomainProblems(node["additionalProperties"], `${at}.additionalProperties`)),
  ];
  const pattern = node["pattern"];
  // the newest minor's dialect here: `defineTool` holds each pattern to the minor the tool declares (`patternMinorProblems`)
  const patternIssue =
    typeof pattern === "string" ? patternProblem(pattern, CONTRACT_VERSION) : undefined;
  return [
    ...own,
    ...nested,
    ...(patternIssue === undefined ? [] : [`${at}: pattern ${patternIssue}`]),
  ];
};

/** The domain of a value's profile keywords (in profile order); a pattern must be of the Annex V2 form. */
const domainOf = (keywords: JsonObject): Derived<Domain | undefined> => {
  if (Object.keys(keywords).length === 0) return { ok: true, value: undefined };
  const wrong = Object.entries(keywords).filter(([key, value]) =>
    key === "pattern" ? typeof value !== "string" : typeof value !== "number",
  );
  if (wrong.length > 0)
    return failed(`a domain keyword has the wrong type: ${JSON.stringify(keywords)}`);
  const pattern = keywords["pattern"];
  const problem =
    typeof pattern === "string" ? patternProblem(pattern, CONTRACT_VERSION) : undefined;
  return problem === undefined
    ? { ok: true, value: keywords }
    : failed(`pattern ${JSON.stringify(pattern)}: ${problem}`);
};

/** The keys a node of one valueType may carry: its type keywords, annotations and its profile. */
const unknownKeys = (node: JsonObject, allowed: ReadonlyArray<string>): ReadonlyArray<string> =>
  Object.keys(node).filter((key) => !ANNOTATION_KEYWORDS.has(key) && !allowed.includes(key));

/** One value's kind, from its flattened node. `json` is the annotated valueType; a node is never asked for `count`. */
const kindOf = (node: JsonObject, annotations: Annotations): Derived<ValueKind> => {
  if (annotations.valueType === "json") {
    const { description: _, title: __, default: ___, examples: ____, ...structure } = node;
    const stated = statedMembers(structure);
    if (!isJsonObject(stated)) return failed("a json domain is not a schema object");
    const problems = jsonDomainProblems(stated, "domain");
    if (problems.length > 0) return failed(...problems);
    return {
      ok: true,
      value: {
        valueType: "json",
        ...(Object.keys(stated).length === 0 ? {} : { domain: stated }),
      },
    };
  }
  const values = node["enum"];
  if (values !== undefined) {
    if (
      !Array.isArray(values) ||
      !values.every((value): value is string => typeof value === "string")
    )
      return failed(`an enum argument takes strings, not ${JSON.stringify(values)}`);
    const extra = unknownKeys(node, ["type", "enum"]);
    if (extra.length > 0)
      return failed(`${extra.join(", ")} is outside the domain profile of an enum`);
    return { ok: true, value: { valueType: "enum", possibleValues: values } };
  }
  const type = node["type"];
  const valued = (
    valueType: ValueKind["valueType"],
    keywords: ReadonlyArray<string>,
  ): Derived<ValueKind> => {
    const extra = unknownKeys(node, ["type", ...keywords]);
    if (extra.length > 0)
      return failed(`${extra.join(", ")} is outside the domain profile of ${valueType}`);
    const domain = domainOf(pick(node, keywords));
    return domain.ok
      ? {
          ok: true,
          value: { valueType, ...(domain.value === undefined ? {} : { domain: domain.value }) },
        }
      : domain;
  };
  if (type === "boolean") return valued("switch", []);
  // an integer is within ±(2^53-1) by its valueType (spec 9.7.5): jsonSchemaOf leaves z.int()'s own bounds implied
  if (type === "integer") return valued("integer", NUMERIC_KEYWORDS);
  if (type === "number") return valued("number", NUMERIC_KEYWORDS);
  if (type === "string")
    return valued(node["format"] === "path" ? "path" : "string", STRING_KEYWORDS);
  return failed(`no valueType for the JSON Schema ${JSON.stringify(node)}`);
};

/** A JSON Schema node with every `pattern` keyword written as the pattern its RegExp means (`patternOfSource`). */
const sourcePatterns = (node: Json): Json => {
  if (Array.isArray(node)) return node.map(sourcePatterns);
  if (!isJsonObject(node)) return node;
  return Object.fromEntries(
    Object.entries(node).map(([key, value]) => [
      key,
      key === "pattern" && typeof value === "string"
        ? patternOfSource(value)
        : sourcePatterns(value),
    ]),
  );
};

/** A schema's JSON Schema (`input` reading) with its patterns as written, flattened; or why it has none. */
const nodeOf = (
  schema: z.ZodType,
): Derived<{ readonly node: JsonObject; readonly definitions: JsonObject }> => {
  let generated: JsonSchemaDocument;
  try {
    generated = jsonSchemaOf(schema, "input");
  } catch (error) {
    return failed(
      `it has no JSON Schema: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const root = sourcePatterns(generated.root);
  const definitions = sourcePatterns(generated.definitions);
  if (!isJsonObject(definitions)) return failed("the JSON Schema's $defs is not an object");
  const flat = flatten(root, definitions);
  return flat.ok ? { ok: true, value: { node: flat.value, definitions } } : flat;
};

/** The typed default of an option (spec 9.7.3), from the node's `default` (zod's `.default(value)`). */
const defaultOf = (node: JsonObject, valueType: ValueType, repeatable: boolean): Derived<Json> => {
  if (valueType === "switch") return { ok: true, value: false };
  const value = node["default"];
  if (value === undefined) return { ok: true, value: valueType === "count" ? 0 : null };
  if (repeatable && valueType !== "count" && !Array.isArray(value))
    return failed(`a repeatable option's default is an array, not ${JSON.stringify(value)}`);
  return { ok: true, value };
};

/** How a field is declared to be optional with its description's default: the helper the problem names. */
const optionalBy = (option: OptionDescription): string =>
  option.valueType === "switch"
    ? "switchOption(help)"
    : option.valueType === "count"
      ? "count(help)"
      : option.default === null
        ? "schema.optional()"
        : "schema.default(value)";

/**
 * Whether an option described as not required decodes as its description says when it is absent (approaches/
 * typescript.md §3.4): to nothing when it has no default, else to what its default decodes to. A switch defaults to
 * false and a count to 0 only through `switchOption` and `count` (or `.default`).
 */
const absentProblem = (
  key: string,
  field: FieldSchema,
  option: OptionDescription,
): string | undefined => {
  if (option.required) return undefined;
  const one = z.object({ [key]: field });
  const absent = one.safeParse({});
  if (!absent.success)
    return `it is described as optional, but the input refuses it absent: declare it with ${optionalBy(option)}`;
  const value: unknown = absent.data[key];
  if (option.default === null)
    return value === undefined
      ? undefined
      : `absent, it decodes to a value its description does not state: declare its default with schema.default(value)`;
  const given = one.safeParse({ [key]: option.default });
  if (!given.success)
    return `its default ${JSON.stringify(option.default)} is not one of its own values`;
  const expected: unknown = given.data[key];
  return JSON.stringify(value) === JSON.stringify(expected)
    ? undefined
    : `absent, it does not decode to its default ${JSON.stringify(option.default)}: declare it with ${optionalBy(option)}`;
};

/** One option from one field of the input object. */
export const describeField = (
  key: string,
  field: FieldSchema,
  property: Json,
  keyRequired: boolean,
  definitions: JsonObject,
): Derived<OptionDescription> => {
  const where = (problems: ReadonlyArray<string>) =>
    failed(...problems.map((problem) => `--${optionName(key)}: ${problem}`));
  if (key === "operands")
    return where(["operands is not an option name: declare operands with operand(...)"]);
  const annotations = annotationsOf(field);
  const checks = checkProblems(field);
  if (checks.length > 0) return where(checks);
  const flat = flatten(property, definitions);
  if (!flat.ok) return where(flat.problems);
  const node = flat.value;
  const hasDefault = node["default"] !== undefined;
  const isArray = node["type"] === "array" && annotations.valueType !== "json";
  const elementNode = isArray
    ? flatten(node["items"] ?? {}, definitions)
    : { ok: true as const, value: node };
  if (!elementNode.ok) return where(elementNode.problems);
  const extraArrayKeys = isArray ? unknownKeys(node, ["type", "items", "minItems"]) : [];
  const minItems = isArray && typeof node["minItems"] === "number" ? node["minItems"] : 0;
  const kind =
    annotations.valueType === "count" ? kindOf(node, {}) : kindOf(elementNode.value, annotations);
  if (!kind.ok) return where(kind.problems);
  const valueType: ValueType = annotations.valueType === "count" ? "count" : kind.value.valueType;
  const repeatable = isArray || valueType === "count";
  const problems = [
    ...extraArrayKeys.map((keyword) => `${keyword} is outside the profile of a repeatable option`),
    ...(isArray && minItems > 1 ? ["a repeatable option takes minItems 1 at most (required)"] : []),
    ...(annotations.valueType === "count" && kind.value.valueType !== "integer"
      ? ["a count is an integer"]
      : []),
    ...(isArray && kind.value.valueType === "switch" ? ["a switch is not repeatable"] : []),
    ...(isArray && keyRequired && !hasDefault && minItems < 1
      ? ["a required repeatable option needs .min(1); an optional one is .optional()"]
      : []),
    ...(annotations.description === undefined
      ? ["no help: give the field a description (.meta({ description }))"]
      : []),
    ...(annotations.valueName === undefined && valueType !== "switch" && valueType !== "count"
      ? ["no valueName: give the field .meta({ valueName })"]
      : []),
    ...(annotations.valueName !== undefined && (valueType === "switch" || valueType === "count")
      ? [`a ${valueType} has no valueName`]
      : []),
    // an environment value is text (spec 10.7 step 5); a switch and a count have none to read
    ...(annotations.env !== undefined && (valueType === "switch" || valueType === "count")
      ? [`a ${valueType} reads no environment variable`]
      : []),
    // a comma list is a repeatable option of one value per piece (spec 9.7.6, Annex S2 rule 18)
    ...(annotations.commaList === true && (!isArray || !COMMA_LIST_TYPES.includes(valueType))
      ? [
          `a comma list is a repeatable string, integer, number, path or enum option, not ${isArray ? "" : "a single "}${valueType}`,
        ]
      : []),
  ];
  if (problems.length > 0) return where(problems);
  const typedDefault = defaultOf(node, valueType, repeatable);
  if (!typedDefault.ok) return where(typedDefault.problems);
  const countDomain =
    valueType === "count" && kind.value.domain !== undefined
      ? Object.fromEntries(
          Object.entries(kind.value.domain).filter(
            ([keyword, value]) => !(keyword === "minimum" && value === 0),
          ),
        )
      : kind.value.domain;
  const domain: Domain | undefined =
    annotations.domainDescription === undefined
      ? countDomain !== undefined && Object.keys(countDomain).length > 0
        ? countDomain
        : undefined
      : { ...countDomain, description: annotations.domainDescription };
  const described: OptionDescription = {
    name: optionName(key),
    ...(annotations.valueName === undefined ? {} : { valueName: annotations.valueName }),
    valueType,
    ...(kind.value.possibleValues === undefined
      ? {}
      : { possibleValues: kind.value.possibleValues }),
    required: keyRequired && !hasDefault && valueType !== "switch" && valueType !== "count",
    repeatable,
    default: typedDefault.value,
    ...(annotations.defaultNote === undefined ? {} : { defaultNote: annotations.defaultNote }),
    ...(domain === undefined ? {} : { domain }),
    ...(annotations.env === undefined ? {} : { env: annotations.env }),
    ...(annotations.commaList === true ? { commaList: true as const } : {}),
    flagOnly: annotations.flagOnly === true,
    ...(annotations.short === undefined ? {} : { short: annotations.short }),
    help: annotations.description ?? "",
  };
  const absent = absentProblem(key, field, described);
  return absent === undefined ? { ok: true, value: described } : where([absent]);
};

/** Every option of an input object, in field order. */
export const describeInput = (
  input: z.ZodObject<InputFields>,
): Derived<ReadonlyArray<OptionDescription>> => {
  // the object's own checks (`.refine` over two fields) are no domain of one option: a validator states them
  const own = input._zod.def.checks ?? [];
  if (own.length > 0)
    return failed(
      `the input has ${own.length} check(s) of its own (${own.map((check) => check._zod.def.check).join(", ")}), outside the domain profile (spec 9.7.4): declare each as one of the command's validators`,
    );
  const generated = nodeOf(input);
  if (!generated.ok) return generated;
  const { node, definitions } = generated.value;
  const properties = node["properties"];
  const required = node["required"];
  const requiredKeys = Array.isArray(required) ? required : [];
  const options: Array<OptionDescription> = [];
  const problems: Array<string> = [];
  for (const [key, field] of Object.entries(input.shape)) {
    const property =
      properties !== undefined && isJsonObject(properties) ? properties[key] : undefined;
    const described =
      property === undefined
        ? failed(`--${optionName(key)}: the JSON Schema has no property ${key}`)
        : describeField(key, field, property, requiredKeys.includes(key), definitions);
    if (described.ok) options.push(described.value);
    else problems.push(...described.problems);
  }
  return problems.length > 0 ? failed(...problems) : { ok: true, value: options };
};

/** One operand (spec 9.6). */
export const describeOperand = (declared: AnyOperand): Derived<OperandDescription> => {
  const where = (problems: ReadonlyArray<string>) =>
    failed(...problems.map((problem) => `<${declared.name}>: ${problem}`));
  const checks = checkProblems(declared.schema);
  if (checks.length > 0) return where(checks);
  const generated = nodeOf(declared.schema);
  if (!generated.ok) return where(generated.problems);
  const annotations = annotationsOf(declared.schema);
  const kind = kindOf(generated.value.node, annotations);
  if (!kind.ok) return where(kind.problems);
  const valueType = kind.value.valueType;
  if (valueType === "switch") return where(["an operand is never a switch"]);
  const domain: Domain | undefined =
    annotations.domainDescription === undefined
      ? kind.value.domain
      : { ...kind.value.domain, description: annotations.domainDescription };
  return {
    ok: true,
    value: {
      name: declared.name,
      valueName: declared.valueName,
      valueType,
      ...(kind.value.possibleValues === undefined
        ? {}
        : { possibleValues: kind.value.possibleValues }),
      required: declared.required,
      variadic: declared.variadic,
      default: null,
      ...(declared.defaultNote === undefined ? {} : { defaultNote: declared.defaultNote }),
      ...(domain === undefined ? {} : { domain }),
      help: declared.help,
    },
  };
};
