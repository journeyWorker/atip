// Validates every example in examples/ against the ATIP JSON Schemas and against the rules JSON Schema cannot
// express (Annex S2 of the spec, and the semantic rules of sections 6, 7, 10 and 13). Run through scripts/validate.sh. The
// checker is a non-normative tool that tests documents against the spec; it is not the definition of conformance (3.7).
//
//   examples/*.json, *.ndjson          must pass every check
//   examples/invalid/*.json, *.ndjson  must fail at least one check (the first problem found is printed)
//
// Which checks apply follows the file name:
//   schema-*   a `schema` answer           schema-doc.schema.json + Annex S2
//   input-*    an --input value            input-document.schema.json; `input-<tool>-<command>-…` also against
//                                           that command's fragment schema and, unless the name contains
//                                           `fragment`, its `argumentsRef`, `required` and `constraints` (10.7)
//   stream-*   an NDJSON stream            stream-line.schema.json + spec 13
//   caller-*   a document of a later minor that a caller of this one must read (spec 15.4, 15.6; also
//              caller-*.ndjson streams and caller-batch-* batch reports): its view must pass
//              the contract schemas read open (`additionalProperties: false` ignored) and fail them closed, so it
//              really carries unknown members; `caller-schema-*` against schema-doc, the rest against envelope
//   anything else: an envelope             envelope.schema.json + spec 6-8, 10.11, and `data` against the
//                                           output schema of the command's own self-description example
//
// Every tool document (all but caller-*) is also checked against the contract minor it declares in
// `meta.contractVersion` (spec 15.5, Annex S2 rule 16): absent means 1.0, which allows none of the 1.1 additions, and
// the rules a minor adds for its own documents apply from that minor: 1.2 makes more options flag-only and reserves
// `STOPPED_MIDWAY` (for a document that declares exactly 1.2); 1.3 requires every error code of a registry to be a core
// code or to follow the `<SUBJECT>_<CONDITION>` grammar with its condition's exit and retryability (7.2.3), and every
// warning code of an envelope to be in the warning registry (7.5.2); 1.5 lets a domain pattern use `\p{White_Space}` and
// `\P{White_Space}` (Annex V2), so a pattern is checked against the profile of the minor its document declares; 1.6 adds
// an option's `commaList` (an example's value of such an option is split on ",", spec 9.7.6, Annex S2 rule 18) and the
// tree's `pathShape` (spec 4.1.1), each refused in an earlier document.
// Documents of an earlier minor are held to the rules of that minor as before.
//
// 1.4 changes the form of the self-description (spec 9, 15.7), so the schema no longer requires what a 1.4 document
// leaves out. A document of 1.0-1.3 is held to what it carried before (`legacyProblems`: `path`, the members at their
// default, `schemas`, `input.option` and `input.schemaRef`, every option and code it accepts). A document that declares 1.4
// is stored compact (spec 5.1), carries no member at its default and none that `x-atip-until` retires (so no
// `validators[].rejects`), lists neither an implied option nor an implied code, names only tree options and reserved
// options its document does not imply (`resolveCommand`; a reserved option has the fixed shape of Annex S2 rule 8, so
// it needs no tree entry), and is read through the full option set (own, named and implied, defaults applied) by every
// rule of Annex S2; its fragment schema is derived from that set (`deriveFragment`, spec 9.9.2) and its refs resolve in
// the schemas answer of the command (examples/schema-schemas-<tool>-<command words joined by ->.json), which holds
// exactly what they reach (spec 9.9.3), the derived fragment as `Input` when the command has `input` (compared
// structurally with the derivation) and one `rejects` list per validator, in order (rule 13 runs on those).
//
// Implied codes (spec 9.5) are `USAGE`, `INTERNAL`, the codes of the features the options and `input` offer, and the
// finer replacements of `USAGE` the tool registers (spec 7.3.2). The registry does not mark a replacement, so this
// checker accepts a registered exit-2 code that is not a core code and whose condition is `INVALID` or `REQUIRED` either
// listed or left out (`usageReplacements`). `--commit` and `--plan-digest` are never implied: a destructive command
// lists them, as an object or as the reserved name.
//
// The command documents and registries of the valid examples (examples/schema-*.json) are the reference that
// reports, inputs and streams are checked against. Every document is validated against its wire shape (scripts/wire-1.ts: the
// contract JSON Schemas of schema/, written in zod; @journeykit/atip 0.2 published them, 0.3 speaks atip/2) before it is read, so the types below describe documents that already passed it. The
// JSON Schemas inside a command document (`schemas`, argument domains, the fragment) are read with `z.fromJSONSchema` (compileSchema).
import { z } from "../packages/atip/node_modules/zod/index.js"
import { CallerWire, Wire, problemsOf } from "./wire-1.ts"
import { readFileSync, readdirSync } from "node:fs"
import { basename, join } from "node:path"

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue }
type JsonObject = { [key: string]: JsonValue }
type SchemaNode = JsonObject | boolean
// A command document as every rule reads it, after `resolveCommand`: the full operand and option set, defaults applied.
type Arg = {
  name: string
  valueType: string
  required: boolean
  default: JsonValue
  repeatable: boolean
  variadic: boolean
  possibleValues?: string[]
  flagOnly: boolean
  short?: string
  domain?: JsonObject
  commaList?: boolean
}
// An argument as its document prints it: in a 1.4 document every member at its default is absent (spec 9.5).
type RawArg = {
  name: string
  valueType?: string
  required?: boolean
  default?: JsonValue
  repeatable?: boolean
  variadic?: boolean
  possibleValues?: string[]
  flagOnly?: boolean
  short?: string
  domain?: JsonObject
  commaList?: boolean
}
type Constraint = { rule: string; names?: string[]; if?: { name: string; in?: JsonValue[] }; then?: string[]; code?: string }
type Validator = { arguments: string[]; code: string; description: string; rejects: string[] }
// In a 1.4 command document a validator has no `rejects`: the schemas answer holds them (spec 9.8.2, 9.9.3).
type RawValidator = Omit<Validator, "rejects"> & { rejects?: string[] }
type Fields = { records: string; paths: string[]; keep?: string[]; default?: string[] }
type RawOutput = { kind?: string; schemaRef: string; schemaVersion?: string; eventRef?: string; batch?: boolean; when?: string; fields?: Fields }
type Output = RawOutput & { kind: string; schemaVersion: string }
type RawInput = { option?: string; schemaRef?: string; argumentsRef?: string; batch?: boolean; maxBytes: number; maxItems?: number; example: JsonObject }
type RawCommandDoc = {
  command: string
  path?: string[]
  effect: string
  async?: boolean
  operands?: RawArg[]
  options?: (RawArg | string)[]
  constraints?: Constraint[]
  validators?: RawValidator[]
  errors?: string[]
  outputs: RawOutput[]
  input?: RawInput
  examples: string[]
  schemas?: Record<string, SchemaNode>
}
// `errors` holds every code the command can emit (implied ones included), `named` the tree options it names, and
// `fragment` is the derived fragment schema of a 1.4 command with input.
type CommandDoc = {
  command: string
  path: string[]
  operands: Arg[]
  options: Arg[]
  constraints?: Constraint[]
  validators?: Validator[]
  errors: string[]
  outputs: Output[]
  input?: RawInput & { batch: boolean }
  examples: string[]
  schemas: Record<string, SchemaNode>
  named: string[]
  fragment?: JsonObject
}
type TreeEntry = { command: string; path?: string[]; kind?: string }
type Reason = { reason: string }
type RegistryEntry = { code: string; exit: number; retryable: boolean; meaning?: string; reasons?: Reason[] }
type WarningEntry = { code: string }
type SchemaData =
  | ({ kind: "command" } & RawCommandDoc)
  | { kind: "tree"; level: string; pathShape?: string[]; query?: string; options?: RawArg[]; commands: TreeEntry[] }
  | { kind: "group"; command: string; path?: string[]; commands: TreeEntry[] }
  | { kind: "schemas"; command: string; schemas: Record<string, SchemaNode>; rejects?: string[][] }
  | { kind: "errors"; errors: RegistryEntry[] }
  | { kind: "error"; error: RegistryEntry }
  | { kind: "warnings"; warnings: WarningEntry[] }
  | { kind: "warning"; warning: WarningEntry }
type NextStep = { command: string; argv: string[] }
type Meta = {
  command?: string
  tool: string
  schemaVersion: string
  contract?: string
  contractVersion?: string
  warnings?: { code: string }[]
  output?: string
  fields?: string[]
  page?: { nextCursor?: string }
  next?: NextStep[]
}
type ErrorBody = {
  code: string
  reason?: string
  field?: string
  hint?: string
  received?: JsonValue
  retryable: boolean
  details?: { code: string; reason?: string }[]
}
type Envelope = { ok: boolean; data?: JsonValue; error?: ErrorBody; meta: Meta }
type BatchItem = { index: number; status: string; error?: ErrorBody }
type StreamLine = {
  type?: string
  command?: string
  tool?: string
  schemaVersion?: string
  contractVersion?: string
  output?: string
  data?: JsonValue
  result?: Envelope
}

const repo = process.argv[2]

/**
 * The contract schema files and their wire shapes. `Wire` is a producer's reading (closed, every rule); `CallerWire` is a caller's
 * (spec 15.6): every object open, and `minItems`, `contains` and the conditional rules dropped, which are the producer's obligations
 * that the tool checks below enforce. Types, `required` members and listed values stay in both.
 */
const CONTRACT_FILES = {
  "envelope.schema.json": "envelope",
  "error.schema.json": "errorObject",
  "registry-entry.schema.json": "registryEntry",
  "warning-entry.schema.json": "warningEntry",
  "guide.schema.json": "guide",
  "input-document.schema.json": "inputDocument",
  "batch-report.schema.json": "batchReport",
  "stream-line.schema.json": "streamLine",
  "schema-doc.schema.json": "schemaAnswer",
} as const
const contractShape = (reading: typeof Wire, file: keyof typeof CONTRACT_FILES): z.ZodType => reading[CONTRACT_FILES[file]]

/** The contract minors this repository describes; a tool declares one of them (spec 15.5). */
const MINORS = ["1.0", "1.1", "1.2", "1.3", "1.4", "1.5", "1.6"]
/** The minor from which a domain pattern may use `\p{White_Space}` and `\P{White_Space}` (spec Annex V2). */
const WHITE_SPACE_SINCE = "1.5"
/** The minor from which a repeatable option may declare `commaList` (spec 9.7.6). */
const COMMA_LIST_SINCE = "1.6"
/** The minor from which a tree may declare `pathShape` (spec 4.1.1). */
const PATH_SHAPE_SINCE = "1.6"
/** The minor from which an option name has one meaning per group rather than tool-wide (Annex S1 item 4). */
const GROUP_MEANING_SINCE = "1.6"
const atLeast = (minor: string, since: string) => MINORS.indexOf(minor) >= MINORS.indexOf(since)
const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/

// The core codes (spec 7.3.1), and the ones every tool registers.
const RESERVED: Record<string, { exit: number; retryable: boolean }> = {
  USAGE: { exit: 2, retryable: false },
  UNKNOWN_COMMAND: { exit: 2, retryable: false },
  COMMAND_REQUIRED: { exit: 2, retryable: false },
  INTERNAL: { exit: 1, retryable: false },
  UNVERIFIABLE: { exit: 1, retryable: false },
  INPUT_INVALID: { exit: 2, retryable: false },
  INPUT_CONFLICT: { exit: 2, retryable: false },
  INPUT_TOO_LARGE: { exit: 2, retryable: false },
  BATCH_INCOMPLETE: { exit: 1, retryable: false },
  PLAN_STALE: { exit: 2, retryable: false },
  OPERATION_REUSED: { exit: 2, retryable: false },
  CURSOR_INVALID: { exit: 2, retryable: false },
}
const ALWAYS = ["USAGE", "UNKNOWN_COMMAND", "COMMAND_REQUIRED", "INTERNAL"]
const PLACEHOLDER = /<[A-Z][A-Z0-9_]*>|\.\.\.|…/
const INTEGER = /^-?(0|[1-9][0-9]*)$/
const JSON_NUMBER = /^-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?$/
const FLAG_ONLY = ["json", "input", "commit", "plan-digest"]
// Since 1.2 (spec 10.6, Annex S2 rule 8), for a document that declares 1.2 or later: the paging and field-selection
// options are flag-only too. A 1.1 or 1.0 document is not held to it. `STOPPED_MIDWAY` is a core code only in a
// document that declares exactly 1.2 (spec 15.7); in 1.3 it does not fit the grammar of 7.2.1.
const FLAG_ONLY_SINCE_12 = ["limit", "cursor", "all", "fields"]
const RESERVED_IN_12: Record<string, { exit: number; retryable: boolean }> = { STOPPED_MIDWAY: { exit: 1, retryable: false } }
// Spec 7.2.1 and 7.2.2: a tool's own error code is `<SUBJECT>_<CONDITION>`; the condition fixes exit and retryability.
const CODE_GRAMMAR =
  /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*_(INVALID|REQUIRED|NOT_FOUND|EXISTS|CONFLICT|STALE|EXPIRED|DENIED|UNSUPPORTED|TOO_LARGE|CORRUPT|UNAVAILABLE|FAILED|INCOMPLETE|TIMEOUT)$/
const CONDITION_EXIT_1 = ["FAILED", "INCOMPLETE", "TIMEOUT"]
const CONDITION_RETRYABLE = ["UNAVAILABLE", "TIMEOUT"]
// Registered either way, by whether repeating the same invocation is safe.
const CONDITION_EITHER = ["FAILED", "INCOMPLETE", "TIMEOUT"]
// Keywords a cut node may use (Annex F5): annotations, and the shape keywords of its kind.
const ANNOTATIONS = ["title", "description", "default", "examples", "deprecated", "readOnly", "writeOnly", "$comment"]
const CUT_OBJECT: Record<string, true> = Object.fromEntries(
  [...ANNOTATIONS, "type", "properties", "required", "additionalProperties"].map((k) => [k, true]),
)
const CUT_ARRAY: Record<string, true> = Object.fromEntries([...ANNOTATIONS, "type", "items", "minItems", "maxItems"].map((k) => [k, true]))
// The domain profile (spec Annex V1): keywords by valueType, and the annotations a domain may carry.
const NUMERIC_KEYWORDS = ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf"]
const STRING_KEYWORDS = ["minLength", "maxLength", "pattern"]
const STRUCTURAL_KEYWORDS = ["type", "enum", "const", "properties", "required", "additionalProperties", "items"]
const DOMAIN_ANNOTATIONS = ["title", "description", "$comment", "format"]
const DOMAIN_KEYWORDS: Record<string, string[]> = {
  integer: NUMERIC_KEYWORDS,
  number: NUMERIC_KEYWORDS,
  count: NUMERIC_KEYWORDS,
  string: STRING_KEYWORDS,
  path: STRING_KEYWORDS,
  json: [...NUMERIC_KEYWORDS, ...STRING_KEYWORDS, ...STRUCTURAL_KEYWORDS],
}

/** A zod schema's problems for a value it rejected, the deepest pointers first (under a union the shallow ones only say that no branch matched), two at most. */
function errorsOf(error: z.ZodError): string {
  return problemsOf(error.issues)
    .toSorted((a, b) => b.pointer.split("/").length - a.pointer.split("/").length)
    .slice(0, 2)
    .map((p) => `${p.pointer || "/"} ${p.message}`)
    .join("; ")
}

/** Why `schema` rejects `value`, or undefined when it accepts it. */
function rejection(schema: z.ZodType, value: unknown): string | undefined {
  const result = schema.safeParse(value)
  return result.success ? undefined : errorsOf(result.error)
}

const isObject = (v: unknown): v is JsonObject => typeof v === "object" && v !== null && !Array.isArray(v)
const refName = (ref: string) => ref.replace("#/schemas/", "")
const camel = (kebab: string) => kebab.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase())
const hasSchema = (doc: { schemas: Record<string, SchemaNode> }, ref: string) => Object.prototype.hasOwnProperty.call(doc.schemas, refName(ref))

// ---- the JSON Schemas of a command document, read with zod ----
// A command document carries JSON Schemas of its own (the output `schemas`, `eventRef` and `argumentsRef` ones, the fragment, argument
// domains). `z.fromJSONSchema` reads them, and it is not a draft 2020-12 validator: `rewrite` first puts each schema into a form it
// reads as the draft does, by rewrites that keep the schema's meaning and relax nothing. What zod refuses (`if`/`then`/`else`,
// `unevaluated*`, `dependent*`) stays refused, so such a schema does not compile.

const CONTRACT_URL = /^https:\/\/atip\.dev\/1\/([a-z-]+\.schema\.json)$/

/**
 * A command schema may name a contract schema by URL (`{"$ref": "https://atip.dev/1/batch-report.schema.json"}`). Those files hold
 * if/then/else, which zod refuses, and stay as they are (schema/ is normative), so the ref is read as the contract's wire shape
 * (`Wire`, which holds the same verdict on every example). That works where the shape stands alone: as the root of the schema, or as a
 * member of its root `allOf`, whose other members bind the same value (the result is an intersection). `refTarget` refuses it anywhere else.
 */
function takeContractShapes(node: SchemaNode): { shapes: z.ZodType[]; rest: SchemaNode } {
  if (typeof node === "boolean") return { shapes: [], rest: node }
  const shape = (ref: JsonValue | undefined): z.ZodType | undefined => {
    const file = typeof ref === "string" ? CONTRACT_URL.exec(ref)?.[1] : undefined
    if (file === undefined) return undefined
    if (!Object.hasOwn(CONTRACT_FILES, file)) throw new Error(`can't resolve reference ${String(ref)}`)
    return contractShape(Wire, file as keyof typeof CONTRACT_FILES)
  }
  const shapes: z.ZodType[] = []
  const { $ref, allOf, ...others } = node
  const rest: JsonObject = { ...others }
  const own = shape($ref)
  if (own) shapes.push(own)
  else if ($ref !== undefined) rest.$ref = $ref
  if (Array.isArray(allOf)) {
    const kept = allOf.filter((member) => {
      const named = isObject(member) && Object.keys(member).length === 1 ? shape(member.$ref) : undefined
      if (named) shapes.push(named)
      return !named
    })
    if (kept.length) rest.allOf = kept
  } else if (allOf !== undefined) rest.allOf = allOf
  return { shapes, rest }
}

/** The `$defs` pointer of a command schema `#/schemas/<Name>`, which `reach` has put into the bundle; any other ref is refused. */
function refTarget(ref: string, reach: (name: string) => void): string {
  const name = /^#\/schemas\/([^/]+)$/.exec(ref)?.[1]
  if (name === undefined) {
    if (CONTRACT_URL.test(ref)) throw new Error(`${ref}: a contract schema is named only as the root of a schema or as a member of its root allOf`)
    throw new Error(`can't resolve reference ${ref}`)
  }
  reach(name)
  return `#/$defs/${name.replaceAll("~", "~0")}`
}

const JSON_TYPES = ["null", "boolean", "object", "array", "number", "string"]
// The keywords whose value is a number.
const LIMITS = ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf", "minLength", "maxLength", "minItems", "maxItems", "minProperties", "maxProperties"]
// The keywords the draft applies to instances of one type only, and lets every other instance pass.
const TYPED_KEYWORDS = [
  "properties", "required", "additionalProperties", "patternProperties", "propertyNames", "minProperties", "maxProperties",
  "items", "prefixItems", "minItems", "maxItems", "uniqueItems", "contains", "minContains", "maxContains",
  "minLength", "maxLength", "pattern", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf",
]

/** `value` as a schema that only it satisfies: zod reads `const` and `enum` by identity, which no object or array has. */
const only = (value: JsonValue): SchemaNode =>
  Array.isArray(value)
    ? { type: "array", minItems: value.length, prefixItems: value.map(only), items: false }
    : isObject(value)
      ? { type: "object", required: Object.keys(value), properties: Object.fromEntries(Object.entries(value).map(([k, v]) => [k, only(v)])), additionalProperties: false }
      : { const: value }

/**
 * The schema as zod reads it as the draft does. The gaps of `z.fromJSONSchema` that the rewrites close:
 *  - `$ref` with sibling keywords, an `anyOf`, `oneOf` or `allOf` beside another one, and `enum` or `const` beside `type`, `properties`,
 *    …: zod keeps one of them and drops the rest. Each keyword becomes a member of one conjunction (below).
 *  - `not`: zod refuses all but `{}`. `not S` is `oneOf [S, true]`: exactly one matches, and `true` always does, so S must not.
 *  - `enum` and `const` of an object or array: zod compares by identity. `only` spells the value as a schema.
 *  - `properties`, `items`, `required`, `pattern`, … without a `type`: zod reads the schema as `any`, and the draft applies each keyword to
 *    the instances of its own type. The schema gets every JSON type, so each keyword meets its own instances.
 *  - `required` names that `properties` lacks: zod ignores them. They become properties that accept anything.
 *  - `minItems` and `maxItems` without `items` or `prefixItems`: zod drops them. `items: true` makes it read them.
 *  - `format`: an annotation here (formats are not asserted, spec Annex V1), but zod asserts the formats it knows. It is left out.
 *  - `allOf`: zod's z.intersection merges the members' results, and then a key that a closed member (`additionalProperties: false`,
 *    `propertyNames`) refuses is no error when another member knows it. The draft judges the keys of each member by that member alone.
 *    The members are joined without z.intersection: A and B hold when `oneOf [anyOf [not A, not B], true]` does (`not` as above).
 *  - a keyword whose value is of the wrong kind (`maximum: null`, `required: "a"`): zod reads the schema as if the keyword were absent;
 *    the draft's meta-schema refuses it, so does `rewrite`.
 *  - the `u` flag of `pattern`: see withUnicodePatterns.
 * Left as zod reads them, since no example reaches the difference: an `integer` is a safe integer (the draft's is any number without a
 * fraction; Annex V3 admits safe integers only, and zod refuses more), and `multipleOf` is approximate for large magnitudes.
 */
function rewrite(node: SchemaNode, reach: (name: string) => void): SchemaNode {
  if (typeof node === "boolean") return node
  if (!isObject(node)) throw new Error("a schema is an object or a boolean")
  const sub = (child: JsonValue) => rewrite(child as SchemaNode, reach)
  const parts: SchemaNode[] = []
  const own: JsonObject = {}
  for (const [key, value] of Object.entries(node)) {
    if (ANNOTATIONS.includes(key) || key === "format") continue
    if (LIMITS.includes(key) ? !(typeof value === "number" && Number.isFinite(value)) : key === "pattern" ? typeof value !== "string" : key === "required" && !(Array.isArray(value) && value.every((name) => typeof name === "string")))
      throw new Error(`${key} is not of the kind the draft allows`)
    if (key === "$ref") parts.push({ $ref: refTarget(String(value), reach) })
    else if (key === "anyOf" || key === "oneOf") parts.push({ [key]: (value as JsonValue[]).map(sub) })
    else if (key === "allOf") parts.push(...(value as JsonValue[]).map(sub))
    else if (key === "not") parts.push({ oneOf: [sub(value), true] })
    else if (key === "const") parts.push(only(value))
    else if (key === "enum") parts.push((value as JsonValue[]).every((v) => v === null || typeof v !== "object") ? { enum: value } : { anyOf: (value as JsonValue[]).map(only) })
    else if (key === "properties" || key === "patternProperties") own[key] = Object.fromEntries(Object.entries(value as JsonObject).map(([name, child]) => [name, sub(child)]))
    else if (key === "items" || key === "additionalProperties" || key === "contains" || key === "propertyNames") own[key] = sub(value)
    else if (key === "prefixItems") own[key] = (value as JsonValue[]).map(sub)
    else own[key] = value
  }
  if (Array.isArray(own.required)) {
    const properties = isObject(own.properties) ? own.properties : (own.properties = {})
    for (const name of own.required) if (!Object.hasOwn(properties, String(name))) properties[String(name)] = true
  }
  if (own.patternProperties !== undefined && isObject(own.additionalProperties)) throw new Error("zod ignores an additionalProperties schema beside patternProperties")
  if (own.type === undefined && Object.keys(own).some((k) => TYPED_KEYWORDS.includes(k))) own.type = JSON_TYPES
  if (own.items === undefined && own.prefixItems === undefined && (own.minItems !== undefined || own.maxItems !== undefined)) own.items = true
  if (Object.keys(own).length) parts.push(own)
  return parts.length === 0 ? {} : parts.length === 1 ? parts[0] : { oneOf: [{ anyOf: parts.map((part) => ({ oneOf: [part, true] })) }, true] }
}

/**
 * Runs `convert` with `new RegExp(source)` reading the source as the draft does, as ECMAScript with the `u` flag (Annex V2 patterns use
 * `\p{White_Space}`). zod builds a `pattern` without the flag, so the class escapes would match their own letters.
 */
function withUnicodePatterns<T>(convert: () => T): T {
  const Native = RegExp
  globalThis.RegExp = new Proxy(Native, {
    construct: (target, args) => Reflect.construct(target, args.length === 1 && typeof args[0] === "string" ? [args[0], "u"] : args),
  })
  try {
    return convert()
  } finally {
    globalThis.RegExp = Native
  }
}

/**
 * The validator of a JSON Schema whose `#/schemas/<Name>` refs resolve in `schemas`. It throws when a ref does not
 * resolve (`can't resolve reference …`) or the schema is not one zod reads.
 */
function compileSchema(root: SchemaNode, schemas: Record<string, SchemaNode> = {}): z.ZodType {
  const defs: Record<string, SchemaNode> = {}
  const reach = (name: string) => {
    if (Object.hasOwn(defs, name)) return
    if (!Object.hasOwn(schemas, name)) throw new Error(`can't resolve reference #/schemas/${name}`)
    defs[name] = {} // a schema that reaches itself finds this placeholder
    const node = rewrite(schemas[name], reach)
    defs[name] = node === true ? {} : node === false ? { not: {} } : node
  }
  // A root that is a ref to one named schema is that schema, and a contract schema stands at its root.
  const named = isObject(root) && Object.keys(root).length === 1 ? /^#\/schemas\/([^/]+)$/.exec(String(root.$ref))?.[1] : undefined
  const { shapes, rest } = takeContractShapes(named !== undefined && Object.hasOwn(schemas, named) ? schemas[named] : root)
  const node = rewrite(shapes.length ? rest : root, reach)
  const bare = node === true || (isObject(node) && Object.keys(node).length === 0)
  const read = () => withUnicodePatterns(() => z.fromJSONSchema({ allOf: [node], $defs: defs } as Parameters<typeof z.fromJSONSchema>[0], { registry: z.registry() }))
  const parts = [...(shapes.length && bare ? [] : [read()]), ...shapes]
  // Every part holds: an `allOf`. z.intersection is not that (see rewrite: it forgives a key that one closed side flags and the other knows).
  return parts.length === 1
    ? parts[0]
    : z.unknown().check((payload) => {
        for (const part of parts) {
          const result = part.safeParse(payload.value)
          if (!result.success) payload.issues.push(...result.error.issues.map((issue) => ({ ...issue, input: payload.value })))
        }
      })
}

/** A validator for one named schema; `#/schemas/X` resolves against `doc.schemas`. */
function commandSchema(doc: { schemas: Record<string, SchemaNode> }, ref: string, mutate?: (schemas: Record<string, SchemaNode>) => void): z.ZodType {
  const schemas = structuredClone(doc.schemas)
  mutate?.(schemas)
  return compileSchema({ $ref: ref }, schemas)
}

/** Splits a documented command line into argv words: whitespace, '…' and "…" quoting, backslash escapes. */
function shellWords(line: string): string[] {
  const words: string[] = []
  let cur = ""
  let quote: string | null = null
  let started = false
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (quote) {
      if (c === quote) quote = null
      else if (c === "\\" && quote === '"' && i + 1 < line.length && ['"', "\\", "$", "`"].includes(line[i + 1])) cur += line[++i]
      else cur += c
    } else if (c === '"' || c === "'") {
      quote = c
      started = true
    } else if (c === "\\" && i + 1 < line.length) {
      cur += line[++i]
      started = true
    } else if (/\s/.test(c)) {
      if (started) words.push(cur)
      cur = ""
      started = false
    } else {
      cur += c
      started = true
    }
  }
  if (quote) throw new Error(`unclosed ${quote} quote`)
  if (started) words.push(cur)
  return words
}

// ---- arguments ----
/** Explicitly given arguments of one invocation: operands in order, options by name (spec 10.7 step 4). */
type Args = { operands: JsonValue[]; options: Map<string, JsonValue> }

/**
 * Numeric strings of integer and number arguments denote numbers, in the JSON number grammar only (10.5). An integer
 * outside the safe range ±(2^53-1) stays a string, so it is refused rather than rounded (Annex V3).
 */
function normalise(valueType: string, v: JsonValue): JsonValue {
  if (typeof v !== "string") return v
  if ((valueType === "integer" || valueType === "count") && INTEGER.test(v) && Number.isSafeInteger(Number(v))) return Number(v)
  if (valueType === "number" && JSON_NUMBER.test(v) && Number.isFinite(Number(v))) return Number(v)
  return v
}

/** A value is valid for its argument's valueType (9.7.2), after normalisation. */
function validValue(arg: Arg, v: JsonValue): boolean {
  const n = normalise(arg.valueType, v)
  switch (arg.valueType) {
    // A JSON integer literal beyond 2^53-1 parses to a number that is not a safe integer, so it is refused too.
    case "integer": return typeof n === "number" && Number.isSafeInteger(n)
    case "number": return typeof n === "number" && Number.isFinite(n)
    case "enum": return typeof n === "string" && (arg.possibleValues ?? []).includes(n)
    case "string": case "path": return typeof n === "string"
    case "json": return n !== null
    case "switch": return typeof n === "boolean"
    case "count": return typeof n === "number" && Number.isSafeInteger(n) && n >= 0
    default: return false
  }
}

/**
 * The I-Regexp (RFC 9485) syntax of the body of a domain pattern, with the restrictions of spec Annex V2 that make the
 * ECMAScript (`u` flag) and Rust `regex` readings of `^body$` agree: no `|` outside parentheses, no `.`, `^` or `$`
 * outside a character class, no `\-` outside a character class, and no `&&` or `~~` inside one (Rust's class
 * intersection and symmetric difference; `--` and a nested `[` are already not I-Regexp). Besides the general
 * categories, a document that declares 1.5 or later may use the one binary property `White_Space`, spelled exactly so,
 * as `\p{White_Space}` or `\P{White_Space}`, in or outside a class. `minor` is the minor the document declares.
 * Returns the first problem, or undefined.
 */
function iregexpProblem(body: string, minor: string): string | undefined {
  const cps = [...body]
  let i = 0
  const SINGLE_ESCAPES = new Set(["(", ")", "*", "+", "-", ".", "?", "[", "\\", "]", "^", "n", "r", "t", "{", "|", "}"])
  const CATEGORY = /^(L[lmotu]?|M[cen]?|N[dlo]?|P[cdefios]?|Z[lps]?|S[ckmo]?|C[cfno]?)$/
  class Bad extends Error {}
  const fail = (what: string): never => {
    throw new Bad(`${what} at offset ${i}`)
  }
  const isCategory = () => cps[i] === "\\" && (cps[i + 1] === "p" || cps[i + 1] === "P")
  const escape = (inClass: boolean) => {
    if (isCategory()) {
      if (cps[i + 2] !== "{") fail("\\p without {")
      const end = cps.indexOf("}", i + 3)
      if (end < 0) fail("unclosed \\p{")
      const name = cps.slice(i + 3, end).join("")
      if (name === "White_Space" && !atLeast(minor, WHITE_SPACE_SINCE))
        fail(`\\${cps[i + 1]}{White_Space} is since ${WHITE_SPACE_SINCE}, but the document declares contract ${minor}`)
      if (name !== "White_Space" && !CATEGORY.test(name)) fail(`unknown category ${name}`)
      i = end + 1
      return
    }
    const c = cps[i + 1]
    if (c === undefined || !SINGLE_ESCAPES.has(c)) fail(`escape \\${c ?? ""} is not I-Regexp`)
    if (c === "-" && !inClass) fail("\\- outside a character class")
    i += 2
  }
  const classChar = (): boolean => {
    const c = cps[i]
    if (c === "\\") {
      escape(true)
      return true
    }
    if (c === undefined || c === "-" || c === "[" || c === "]") return false
    if ((c === "&" || c === "~") && cps[i + 1] === c) fail(`${c}${c} in a character class (a set operation in Rust)`)
    i++
    return true
  }
  const charClass = () => {
    i++
    if (cps[i] === "^") i++
    let items = 0
    if (cps[i] === "-") {
      i++
      items++
    }
    while (cps[i] !== "]") {
      if (cps[i] === undefined) fail("unclosed [")
      if (isCategory()) escape(true)
      else if (cps[i] === "-" && cps[i + 1] === "]") i++
      else {
        if (!classChar()) fail(`${cps[i]} in a character class`)
        if (cps[i] === "-" && cps[i + 1] !== "]") {
          i++
          if (isCategory() || !classChar()) fail("bad range")
        }
      }
      items++
    }
    if (!items) fail("empty character class")
    i++
  }
  const digits = () => {
    if (!/[0-9]/.test(cps[i] ?? "")) fail("quantifier without digits")
    while (/[0-9]/.test(cps[i] ?? "")) i++
  }
  const quantifier = () => {
    const c = cps[i]
    if (c === "*" || c === "+" || c === "?") i++
    else if (c === "{") {
      i++
      digits()
      if (cps[i] === ",") {
        i++
        if (/[0-9]/.test(cps[i] ?? "")) digits()
      }
      if (cps[i] !== "}") fail("unclosed {")
      i++
    }
  }
  const alternatives = (depth: number) => {
    branch(depth)
    while (cps[i] === "|") {
      if (depth === 0) fail("| outside parentheses")
      i++
      branch(depth)
    }
  }
  const branch = (depth: number) => {
    while (i < cps.length && cps[i] !== "|" && cps[i] !== ")") {
      const c = cps[i]
      if (c === "(") {
        i++
        alternatives(depth + 1)
        if (cps[i] !== ")") fail("unclosed (")
        i++
      } else if (c === "[") charClass()
      else if (c === "\\") escape(false)
      else if (c === ".") fail(". outside a character class")
      else if (c === "^" || c === "$") fail(`${c} outside a character class`)
      else if ("*+?{}]".includes(c)) fail(`${c} without an atom`)
      else i++
      quantifier()
    }
  }
  try {
    alternatives(0)
    if (i < cps.length) fail(`unmatched ${cps[i]}`)
  } catch (e) {
    if (e instanceof Bad) return e.message
    throw e
  }
  return undefined
}

/**
 * The recorded cross-engine results (scripts/regex-cases.json): what the Rust regex crate does with each pattern, as
 * verified by scripts/regex-parity. A pattern of the form must compile in both engines (Annex V2); the ECMAScript half
 * is checked here, the Rust half comes from the record, so every pattern an example uses must be recorded.
 */
type UnicodeDifference = { kind: string; codePoint: string; ecmascript: string; rust: string }
type RegexCase = {
  pattern: string
  value: string
  form: boolean
  /** The minor from which the pattern has the form; absent: every minor. */
  formSince?: string
  ecmascript: boolean | "error"
  rust: boolean | "error"
  difference?: UnicodeDifference
}
type RegexRecord = { engines: { ecmascript: { unicode: string }; rust: { unicode: string } }; cases: RegexCase[] }
const regexRecord = JSON.parse(readFileSync(join(repo, "scripts", "regex-cases.json"), "utf8")) as RegexRecord
const regexCases = regexRecord.cases

/**
 * The form of spec Annex V2 in a document that declares `minor`: `^`, an I-Regexp body with its restrictions, `$`;
 * ECMAScript `u` compiles it.
 */
function patternFormProblem(pattern: string, minor: string): string | undefined {
  const body = pattern.startsWith("^") && pattern.endsWith("$") && pattern.length >= 2 ? pattern.slice(1, -1) : undefined
  if (body === undefined) return "is not ^…$"
  const problem = iregexpProblem(body, minor)
  if (problem) return problem
  try {
    new RegExp(pattern, "u")
  } catch {
    return "does not compile as an ECMAScript pattern with the u flag"
  }
  return undefined
}

/** A domain pattern of a document that declares `minor`: the form, and compiling with the Rust regex crate's default limits, as recorded. */
function patternProblem(pattern: string, minor: string): string | undefined {
  const form = patternFormProblem(pattern, minor)
  if (form) return form
  const recorded = regexCases.find((c) => c.pattern === pattern)
  if (!recorded) return "is not recorded in scripts/regex-cases.json, so its Rust reading is unknown"
  if (recorded.rust === "error") return "the Rust regex crate refuses it with its default limits (scripts/regex-cases.json)"
  return undefined
}

/** Whether `value` is one code point of general category `category` in this ECMAScript engine's Unicode tables. */
const hasCategory = (value: string, category: string) => new RegExp(`^\\p{${category}}$`, "u").test(value)

/**
 * The ECMAScript half of a `unicode-version` difference (spec Annex V2): the value is the recorded single code point, the
 * pattern depends on a category, the two recorded categories differ, and this engine's tables give the code point the
 * recorded ECMAScript category and not the Rust one. scripts/regex-parity verifies the Rust half.
 */
function differenceProblem(c: RegexCase, d: UnicodeDifference): string | undefined {
  if (d.kind !== "unicode-version") return `unknown difference kind ${d.kind}`
  if (regexRecord.engines.ecmascript.unicode === regexRecord.engines.rust.unicode) return "both engines are recorded with the same Unicode version"
  const cps = [...c.value]
  const codePoint = cps.length === 1 ? `U+${cps[0].codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}` : undefined
  if (codePoint !== d.codePoint) return `the value is not the single code point ${d.codePoint}`
  if (!/\\[pP]\{/.test(c.pattern)) return "the pattern uses no Unicode category, so a table version cannot explain the difference"
  if (d.ecmascript === d.rust) return "the recorded categories are the same"
  if (!hasCategory(c.value, d.ecmascript)) return `this engine's tables do not give ${d.codePoint} the category ${d.ecmascript}`
  if (hasCategory(c.value, d.rust)) return `this engine's tables also give ${d.codePoint} the category ${d.rust}`
  return undefined
}

/**
 * Every recorded case: `form` (at every minor, `formSince` included) and `ecmascript` hold, and a pattern of the form that
 * Rust compiles agrees in both engines, unless the case is a verified `unicode-version` difference. Any other
 * disagreement is a failure, and a case marked as a difference on which the engines agree is stale. The record names the
 * Unicode version of each engine; this engine must have the recorded one, or the record must be made again.
 */
function checkRegexCases(): string[] {
  const problems: string[] = []
  const running = process.versions.unicode
  if (running !== regexRecord.engines.ecmascript.unicode)
    problems.push(`the record was made with ECMAScript Unicode ${regexRecord.engines.ecmascript.unicode}, this engine has ${running}: record the cases again`)
  for (const c of regexCases) {
    const where = `${c.pattern} ${JSON.stringify(c.value)}`
    if (c.formSince !== undefined && (!c.form || !MINORS.includes(c.formSince) || c.formSince === MINORS[0]))
      problems.push(`${where}: formSince ${c.formSince} needs form true and a minor after ${MINORS[0]}`)
    for (const minor of MINORS) {
      const expected = c.form && (c.formSince === undefined || atLeast(minor, c.formSince))
      if ((patternFormProblem(c.pattern, minor) === undefined) !== expected)
        problems.push(`${where}: form in a ${minor} document is recorded as ${expected}`)
    }
    let observed: boolean | "error"
    try {
      observed = new RegExp(c.pattern, "u").test(c.value)
    } catch {
      observed = "error"
    }
    if (observed !== c.ecmascript) problems.push(`${where}: ECMAScript gives ${observed}, recorded ${c.ecmascript}`)
    const disagree = c.form && c.rust !== "error" && c.ecmascript !== c.rust
    if (c.difference) {
      if (!disagree) problems.push(`${where}: marked as a ${c.difference.kind} difference, but the engines agree or the case is not of the form`)
      const problem = differenceProblem(c, c.difference)
      if (problem) problems.push(`${where}: ${problem}`)
    } else if (disagree) problems.push(`${where}: the engines disagree on a pattern of the form`)
  }
  return problems
}

/** A domain uses only the profile of its argument's valueType (spec Annex V1) in a document that declares `minor`, checked structurally. */
function domainProblems(arg: Arg, node: JsonValue, at: string, minor: string, problems: string[]) {
  const keywords = DOMAIN_KEYWORDS[arg.valueType]
  if (!keywords) return void problems.push(`${at}: a ${arg.valueType} argument has no domain (spec Annex V1)`)
  if (!isObject(node)) return void problems.push(`${at}: a domain schema is an object`)
  const integral = arg.valueType === "integer" || arg.valueType === "count"
  for (const [k, v] of Object.entries(node)) {
    if (DOMAIN_ANNOTATIONS.includes(k)) continue
    if (!keywords.includes(k)) {
      problems.push(`${at}: keyword ${k} is outside the domain profile of ${arg.valueType} (spec Annex V1)`)
      continue
    }
    if (NUMERIC_KEYWORDS.includes(k)) {
      // Integer and count bounds are safe integers; number and json bounds are any finite binary64 (Annex V3).
      if (typeof v !== "number" || !Number.isFinite(v)) problems.push(`${at}: ${k} is not a finite number`)
      else if (integral && !Number.isSafeInteger(v)) problems.push(`${at}: ${k} ${v} is not a safe integer (spec Annex V3)`)
      else if (k === "multipleOf" && v <= 0) problems.push(`${at}: multipleOf is not positive`)
    }
    if (k === "pattern") {
      const problem = typeof v === "string" ? patternProblem(v, minor) : "is not a string"
      if (problem) problems.push(`${at}: pattern ${JSON.stringify(v)}: ${problem} (spec Annex V2)`)
    }
    if ((k === "enum" || k === "const") && [v].flat().some((x) => x !== null && typeof x === "object"))
      problems.push(`${at}: ${k} admits only scalar values in a domain (spec Annex V1)`)
    if (k === "properties" && isObject(v)) for (const [name, child] of Object.entries(v)) domainProblems(arg, child, `${at}/properties/${name}`, minor, problems)
    if (k === "items" || (k === "additionalProperties" && typeof v !== "boolean")) domainProblems(arg, v, `${at}/${k}`, minor, problems)
  }
}

/** The compiled `domain` of an argument (Annex V1), cached per argument object. */
const domains = new WeakMap<Arg, z.ZodType>()
function domainOf(arg: Arg): z.ZodType | undefined {
  if (!arg.domain) return undefined
  let v = domains.get(arg)
  if (!v) {
    v = compileSchema(arg.domain)
    domains.set(arg, v)
  }
  return v
}

function checkValue(where: string, arg: Arg, v: JsonValue, problems: string[]) {
  if (typeof v === "string" && PLACEHOLDER.test(v)) problems.push(`${where}: placeholder ${v}`)
  if (!validValue(arg, v)) return void problems.push(`${where}: ${JSON.stringify(v)} is not a valid ${arg.valueType} value`)
  const domain = domainOf(arg)
  const outside = domain && rejection(domain, normalise(arg.valueType, v))
  if (outside !== undefined) problems.push(`${where}: ${JSON.stringify(v)} is outside the domain of ${arg.name}: ${outside}`)
}

/** Each operand value against its operand (the last one takes the rest when variadic). */
function checkOperands(doc: CommandDoc, operands: JsonValue[], where: string, problems: string[]) {
  operands.forEach((v, i) => {
    const arg = doc.operands[Math.min(i, doc.operands.length - 1)]
    if (arg && (i < doc.operands.length || arg.variadic)) checkValue(`${where} operand ${i}`, arg, v, problems)
  })
}

/** Requirements and constraints over the explicitly given arguments (spec 9.8, 10.7 step 6). */
function checkRequirements(doc: CommandDoc, args: Args, where: string, problems: string[]) {
  const operandIndex = (name: string) => doc.operands.findIndex((o) => o.name === name)
  const given = (name: string) => args.options.has(name) || (operandIndex(name) >= 0 && args.operands.length > operandIndex(name))
  const valuesOf = (name: string): JsonValue[] => {
    const option = doc.options.find((o) => o.name === name)
    if (option) {
      const v = args.options.get(name) ?? null
      return (option.repeatable && Array.isArray(v) ? v : [v]).map((x) => normalise(option.valueType, x))
    }
    const i = operandIndex(name)
    const arg = doc.operands[i]
    return (arg.variadic ? args.operands.slice(i) : [args.operands[i] ?? null]).map((x) => normalise(arg.valueType, x))
  }
  for (const o of doc.options) if (o.required && !args.options.has(o.name)) problems.push(`${where}: required --${o.name} missing`)
  const requiredOperands = doc.operands.filter((o) => o.required).length
  if (args.operands.length < requiredOperands) problems.push(`${where}: ${requiredOperands} operand(s) required`)
  if (!doc.operands.some((o) => o.variadic) && args.operands.length > doc.operands.length) problems.push(`${where}: too many operands`)
  for (const c of doc.constraints ?? []) {
    if (c.names) {
      const n = c.names.filter(given).length
      const violated = (c.rule === "atLeastOne" && n < 1) || (c.rule === "exactlyOne" && n !== 1) || (c.rule === "atMostOne" && n > 1)
      if (violated) problems.push(`${where}: constraint ${c.rule} ${c.names} violated`)
      continue
    }
    const condition = c.if
    if (!condition || !given(condition.name)) continue
    // Spec 9.8.1: condition literals and actual values are compared after the same normalisation.
    const target = [...doc.operands, ...doc.options].find((a) => a.name === condition.name)
    const literals = (condition.in ?? []).map((x) => normalise(target?.valueType ?? "string", x))
    if (condition.in && !valuesOf(condition.name).some((v) => literals.some((l) => jsonEqual(l, v)))) continue
    for (const t of c.then ?? []) {
      if (c.rule === "requires" && !given(t)) problems.push(`${where}: ${condition.name} requires ${t}`)
      if (c.rule === "forbids" && given(t)) problems.push(`${where}: ${condition.name} forbids ${t}`)
    }
  }
}

/** The explicit arguments of one --input document: camelCase keys name options (spec 10.5). */
function documentArgs(doc: CommandDoc, item: JsonObject, where: string, problems: string[]): Args {
  const operands = item.operands
  const args: Args = { operands: Array.isArray(operands) ? operands : [], options: new Map() }
  checkOperands(doc, args.operands, where, problems)
  for (const [key, value] of Object.entries(item)) {
    if (key === "operands") continue
    const option = doc.options.find((o) => camel(o.name) === key)
    if (!option) {
      problems.push(`${where}/${key}: no such option`)
      continue
    }
    if (option.flagOnly) problems.push(`${where}/${key}: flag-only option in a document`)
    const values = option.repeatable && option.valueType !== "count" && Array.isArray(value) ? value : [value]
    for (const v of values) checkValue(`${where}/${key}`, option, v, problems)
    const absent = (option.valueType === "switch" && value === false) || (option.valueType === "count" && value === 0)
    if (!absent) args.options.set(option.name, value)
  }
  return args
}

/** Structural JSON equality: arrays by order, objects by members whatever their order, no scalar equals an array. */
function jsonEqual(a: JsonValue, b: JsonValue): boolean {
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => jsonEqual(x, b[i]))
  if (isObject(a) || isObject(b)) {
    if (!isObject(a) || !isObject(b)) return false
    const keys = Object.keys(a)
    return keys.length === Object.keys(b).length && keys.every((k) => k in b && jsonEqual(a[k], b[k]))
  }
  return a === b
}

/** An argument's value normalised by its valueType and cardinality (10.7 step 3). */
function normaliseArgument(arg: Arg, v: JsonValue): JsonValue {
  if (arg.repeatable && arg.valueType !== "count") return Array.isArray(v) ? v.map((x) => normalise(arg.valueType, x)) : [normalise(arg.valueType, v)]
  return normalise(arg.valueType, v)
}

/**
 * The argument object of an invocation (spec 10.7 step 6), which `argumentsRef` describes: `operands` normalised (absent
 * operands with a non-null default appended in order), then every non-flag-only option under its camelCase name with
 * its normalised explicit value, or its non-null default. Environment values are not modelled here: fixtures have none.
 */
function argumentObject(doc: CommandDoc, args: Args): JsonObject {
  const object: JsonObject = {}
  const operands = args.operands.map((v, i) => normalise(doc.operands[Math.min(i, doc.operands.length - 1)]?.valueType ?? "string", v))
  for (const o of doc.operands.slice(operands.length)) {
    if (o.default === null) break
    // A variadic operand with no explicit value contributes the elements of its default, in order (S3).
    if (o.variadic) operands.push(...(Array.isArray(o.default) ? o.default : [o.default]).map((d) => normalise(o.valueType, d)))
    else operands.push(normalise(o.valueType, o.default))
  }
  if (operands.length) object.operands = operands
  for (const o of doc.options) {
    if (o.flagOnly) continue
    const explicit = args.options.get(o.name)
    const value = explicit !== undefined ? normaliseArgument(o, explicit) : o.default
    if (value !== null) object[camel(o.name)] = value
  }
  return object
}

/**
 * Step 6 of 10.7 on the merged arguments: requirements, constraints, and the informative `argumentsRef` (9.9.2). A
 * validator's `rejects` invocation skips `argumentsRef`, which may describe that very validator (Annex S2 rule 13).
 */
const argumentSchemas = new WeakMap<CommandDoc, z.ZodType>()
function checkArguments(doc: CommandDoc, args: Args, where: string, problems: string[], withArgumentsRef = true) {
  checkRequirements(doc, args, where, problems)
  if (!withArgumentsRef) return
  const ref = doc.input?.argumentsRef
  if (!ref || !hasSchema(doc, ref)) return
  let validate = argumentSchemas.get(doc)
  if (!validate) {
    validate = commandSchema(doc, ref)
    argumentSchemas.set(doc, validate)
  }
  const failure = rejection(validate, argumentObject(doc, args))
  if (failure !== undefined) problems.push(`${where}: the argument object fails argumentsRef: ${failure}`)
}

/** Compares a document's arguments with argv's and merges them (spec 10.7 steps 3-4). */
function mergeArgs(argv: Args, document: Args, where: string, problems: string[], doc: CommandDoc): Args {
  if (argv.operands.length && document.operands.length) {
    const normaliseOperands = (ops: JsonValue[]) => ops.map((v, i) => normalise(doc.operands[Math.min(i, doc.operands.length - 1)]?.valueType ?? "string", v))
    if (!jsonEqual(normaliseOperands(argv.operands), normaliseOperands(document.operands))) problems.push(`${where}: INPUT_CONFLICT on /operands`)
  }
  const options = new Map(argv.options)
  for (const [name, v] of document.options) {
    const option = doc.options.find((o) => o.name === name)
    const previous = options.get(name)
    if (option && previous !== undefined && !jsonEqual(normaliseArgument(option, previous), normaliseArgument(option, v)))
      problems.push(`${where}: INPUT_CONFLICT on /${camel(name)}`)
    options.set(name, v)
  }
  return { operands: argv.operands.length ? argv.operands : document.operands, options }
}

/** Parses a documented invocation by the grammar of spec 4.2 against a command document (Annex S2 rule 12). */
function parseInvocation(doc: CommandDoc, tool: string, line: string, problems: string[], withArgumentsRef = true) {
  const where = `example ${JSON.stringify(line)}`
  let words: string[]
  try {
    words = shellWords(line)
  } catch (e) {
    return void problems.push(`${where}: ${(e as Error).message}`)
  }
  if (words.some((w) => PLACEHOLDER.test(w))) return void problems.push(`${where}: placeholder or ellipsis`)
  if (words[0] !== tool) return void problems.push(`${where}: does not start with ${tool}`)
  if (words.slice(1, 1 + doc.path.length).join(" ") !== doc.command) return void problems.push(`${where}: path is not ${doc.command}`)
  const args: Args = { operands: [], options: new Map() }
  let documents: Args[] | undefined
  const rest = words.slice(1 + doc.path.length)
  const plain = (w: string | undefined) => w !== undefined && (w === "-" || (w !== "" && !w.startsWith("-")))
  for (let i = 0; i < rest.length; i++) {
    const word = rest[i]
    if (word === "--") {
      args.operands.push(...rest.slice(i + 1))
      break
    }
    if (plain(word)) {
      args.operands.push(word)
      continue
    }
    let option: Arg | undefined
    let value: string | undefined
    let joined = false
    if (word.startsWith("--")) {
      const [name, ...eq] = word.slice(2).split("=")
      option = doc.options.find((o) => o.name === name)
      if (eq.length) {
        joined = true
        value = eq.join("=")
      }
    } else if (/^-[A-Za-z]$/.test(word)) {
      option = doc.options.find((o) => o.short === word.slice(1))
    }
    if (!option) {
      problems.push(`${where}: unknown option ${word}`)
      continue
    }
    if (option.valueType === "switch" || option.valueType === "count") {
      if (joined) problems.push(`${where}: --${option.name} takes no value`)
      const previous = args.options.get(option.name)
      args.options.set(option.name, option.valueType === "count" ? (typeof previous === "number" ? previous : 0) + 1 : true)
      continue
    }
    if (!joined) {
      if (!plain(rest[i + 1])) {
        problems.push(`${where}: --${option.name} needs a value (a value starting with "-" needs --${option.name}=…)`)
        continue
      }
      value = rest[++i]
    }
    const text = value ?? ""
    if (option.name === "input") {
      if (documents) problems.push(`${where}: --input given twice`)
      documents = inlineDocuments(doc, text, `${where} --input`, problems)
      continue
    }
    // Spec 9.7.6: a comma-list option's argv value is split on "," into several values; an empty piece is invalid.
    const pieces = option.commaList ? text.split(",") : [text]
    if (pieces.includes("")) problems.push(`${where}: --${option.name}=${text} has an empty piece (spec 9.7.6)`)
    const values = pieces.map((piece): JsonValue => {
      if (option?.valueType !== "json") return piece
      try {
        return JSON.parse(piece) as JsonValue
      } catch {
        problems.push(`${where}: --${option.name} is not JSON`)
        return piece
      }
    })
    for (const typed of values) checkValue(`${where} --${option.name}`, option, typed, problems)
    const previous = args.options.get(option.name)
    if (option.repeatable) args.options.set(option.name, [...(Array.isArray(previous) ? previous : []), ...values])
    else if (previous !== undefined) problems.push(`${where}: --${option.name} given twice`)
    else args.options.set(option.name, values[0])
  }
  // A count's value is its number of occurrences, known only once every word is read (9.7.2).
  for (const o of doc.options) {
    const n = args.options.get(o.name)
    if (o.valueType === "count" && n !== undefined) checkValue(`${where} --${o.name}`, o, n, problems)
  }
  const typedOperands = args.operands.map((v, i) => {
    const arg = doc.operands[Math.min(i, doc.operands.length - 1)]
    if (arg?.valueType !== "json" || typeof v !== "string") return v
    try {
      return JSON.parse(v) as JsonValue
    } catch {
      problems.push(`${where}: operand ${i} is not JSON`)
      return v
    }
  })
  checkOperands(doc, typedOperands, where, problems)
  const argv = { ...args, operands: typedOperands }
  // Spec 10.7: each document is merged with the argv arguments and validated as a complete invocation.
  for (const [i, document] of (documents ?? [undefined]).entries()) {
    const at = documents && documents.length > 1 ? `${where} item ${i}` : where
    checkArguments(doc, document ? mergeArgs(argv, document, at, problems, doc) : argv, at, problems, withArgumentsRef)
  }
}

/** Frames and validates an inline `--input` value of an example as spec 10.2-10.7 say (Annex S2 rule 12). */
function inlineDocuments(doc: CommandDoc, text: string, where: string, problems: string[]): Args[] | undefined {
  if (!/^\s*[{[]/.test(text)) return void problems.push(`${where}: an example must not read stdin or a file (--input ${text})`)
  if (!doc.input) return void problems.push(`${where}: the command declares no input`)
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return void problems.push(`${where}: not JSON`)
  }
  const refusal = rejection(Wire.inputDocument, parsed)
  if (refusal !== undefined) return void problems.push(`${where}: ${refusal}`)
  const value = parsed as JsonObject | JsonObject[]
  if (Array.isArray(value)) {
    if (!doc.input.batch) return void problems.push(`${where}: a batch, but ${doc.command} takes no batch (spec 10.4)`)
    if (value.length > (doc.input.maxItems ?? 0)) problems.push(`${where}: a batch over maxItems`)
  }
  const fragment = fragmentValidator(doc)
  return (Array.isArray(value) ? value : [value]).map((item, i) => {
    const at = Array.isArray(value) ? `${where} /${i}` : where
    const misfit = rejection(fragment, item)
    if (misfit !== undefined) problems.push(`${at}: fragment: ${misfit}`)
    return documentArgs(doc, item, at, problems)
  })
}

// ---- projection (Annex F, spec 6.10) ----
/** The decoded segments of an RFC 6901 pointer (`~1` is `/`, `~0` is `~`). */
const decodePointer = (pointer: string) => pointer.split("/").slice(1).map((s) => s.replace(/~1/g, "/").replace(/~0/g, "~"))

/**
 * The steps of a field path (Annex F1): `.name`, or since 1.1 a bracketed JSON string `["a.b"]` for a member
 * whose name is not an identifier, each optionally followed by `[]`. Undefined when the path is malformed.
 */
type Step = { name: string; array: boolean; bracket: boolean }
function parseFieldPath(path: string): Step[] | undefined {
  const steps: Step[] = []
  let i = 0
  while (i < path.length) {
    let name = ""
    let bracket = false
    if (path.startsWith('["', i)) {
      let j = i + 2
      for (; j < path.length && path[j] !== '"'; j++) {
        if (path[j] === "\u0000") return undefined // argv cannot carry NUL (Annex F1)
        if (path[j] === "\\") {
          if (path[j + 1] !== '"' && path[j + 1] !== "\\") return undefined
          j++
        }
        name += path[j]
      }
      if (!path.startsWith('"]', j)) return undefined
      bracket = true
      i = j + 2
    } else {
      if (steps.length) {
        if (path[i] !== ".") return undefined
        i++
      }
      name = /^[A-Za-z_][A-Za-z0-9_]*/.exec(path.slice(i))?.[0] ?? ""
      if (!name) return undefined
      i += name.length
    }
    const array = path.startsWith("[]", i)
    if (array) i += 2
    steps.push({ name, array, bracket })
  }
  return steps.length ? steps : undefined
}
const stepNames = (path: string) => (parseFieldPath(path) ?? []).map((s) => s.name)

/** Spec Annex S2 rule 15: brackets exactly for names that are not identifiers. */
function fieldPathProblem(path: string): string | undefined {
  const steps = parseFieldPath(path)
  if (!steps) return `field path ${path} is malformed (Annex F1)`
  const named = steps.find((s) => s.bracket && IDENT.test(s.name))
  if (named) return `field path ${path} writes the identifier ${named.name} in brackets (Annex S2 rule 15)`
  return undefined
}

/** A trie of field paths: a member maps to WHOLE (covered, kept entirely) or to the trie of its kept descendants. */
const WHOLE = "whole"
type Trie = Map<string, Trie | typeof WHOLE>
function fieldTrie(paths: string[]): Trie {
  const root: Trie = new Map()
  for (const path of paths) {
    const segments = stepNames(path)
    let node = root
    for (const [i, segment] of segments.entries()) {
      const existing = node.get(segment)
      if (existing === WHOLE) break // an ancestor is covered: this path adds nothing (rule 2)
      if (i === segments.length - 1) {
        node.set(segment, WHOLE) // covers the member, replacing any narrower selection below it
        break
      }
      const child: Trie = existing ?? new Map()
      node.set(segment, child)
      node = child
    }
  }
  return root
}

/** Members present that no kept path covers and that are not ancestors of a kept path (rules 2-3). */
function leaks(value: JsonValue, trie: Trie, at: string, found: string[]) {
  if (Array.isArray(value)) return value.forEach((v, i) => leaks(v, trie, `${at}/${i}`, found))
  if (!isObject(value)) return
  for (const [k, v] of Object.entries(value)) {
    const child = trie.get(k)
    if (child === undefined) found.push(`${at}/${k}`)
    else if (child !== WHOLE) leaks(v, child, `${at}/${k}`, found)
  }
}

/** Follows `$ref`s to the schema they name. */
function deref(schemas: Record<string, SchemaNode>, node: SchemaNode | undefined): SchemaNode | undefined {
  let current = node
  for (let i = 0; i < 16 && isObject(current) && typeof current.$ref === "string" && current.$ref.startsWith("#/schemas/"); i++)
    current = schemas[refName(current.$ref)]
  return current
}

/** The non-null branch of a null-admitting `anyOf`, or the node itself. */
function nonNull(schemas: Record<string, SchemaNode>, node: SchemaNode | undefined): SchemaNode | undefined {
  const n = deref(schemas, node)
  if (isObject(n) && Array.isArray(n.anyOf)) return deref(schemas, n.anyOf.find((b) => !(isObject(b) && b.type === "null")) as SchemaNode)
  return n
}

const typesOf = (node: JsonObject) => [node.type].flat().filter((t): t is string => typeof t === "string")

/**
 * Checks that every cut node along `trie` is projectable (Annex F5, Annex S2 rule 11). The caller passes the output's
 * root schema and a trie that starts with the decoded `fields.records` segments, so the spine above the records is
 * checked as well as the records, the record and the ancestors of every declared path.
 */
function checkCut(schemas: Record<string, SchemaNode>, node: SchemaNode | undefined, trie: Trie, at: string, problems: string[]) {
  if (node === undefined) return // a member the schema does not declare: rule 11's path check reports it
  if (!isObject(node)) return void problems.push(`${at}: the boolean schema ${node} is not a projectable cut node (Annex F5)`)
  const annotationsOnly = (allowed: string) =>
    Object.keys(node).filter((k) => k !== allowed && !ANNOTATIONS.includes(k)).forEach((k) => problems.push(`${at}: keyword ${k} beside ${allowed} in a cut node (Annex F5)`))
  if (typeof node.$ref === "string") {
    annotationsOnly("$ref")
    return checkCut(schemas, deref(schemas, node), trie, at, problems)
  }
  if (node.anyOf !== undefined) {
    annotationsOnly("anyOf")
    const branches = Array.isArray(node.anyOf) ? node.anyOf : []
    const isNull = (b: JsonValue) => isObject(b) && b.type === "null" && Object.keys(b).length === 1
    if (branches.length !== 2 || branches.filter(isNull).length !== 1) return void problems.push(`${at}: anyOf in a cut node must be exactly one schema and {"type":"null"}`)
    return checkCut(schemas, branches.find((b) => !isNull(b)) as SchemaNode, trie, at, problems)
  }
  const types = typesOf(node)
  if (!types.length) return void problems.push(`${at}: a cut node declares no type (Annex F5)`)
  if (types.includes("array") || node.items !== undefined) {
    for (const k of Object.keys(node)) if (!CUT_ARRAY[k]) problems.push(`${at}: keyword ${k} in an array cut node (Annex F5)`)
    if (types.some((t) => t !== "array" && t !== "null")) problems.push(`${at}: an array cut node admits ${types}`)
    return checkCut(schemas, node.items as SchemaNode, trie, `${at}[]`, problems)
  }
  for (const k of Object.keys(node)) if (!CUT_OBJECT[k]) problems.push(`${at}: keyword ${k} in an object cut node (Annex F5)`)
  if (types.some((t) => t !== "object" && t !== "null")) problems.push(`${at}: an object cut node admits ${types}`)
  const props = isObject(node.properties) ? node.properties : {}
  for (const [member, child] of trie) if (child !== WHOLE) checkCut(schemas, props[member] as SchemaNode, child, `${at}.${member}`, problems)
}

/** The schema at the `records` pointer of an output schema (the record array, or the record). */
function recordsSchema(schemas: Record<string, SchemaNode>, output: Output): SchemaNode | undefined {
  let node = nonNull(schemas, schemas[refName(output.schemaRef)])
  for (const segment of decodePointer(output.fields?.records ?? "")) {
    const props = isObject(node) && isObject(node.properties) ? node.properties : {}
    node = props[segment] as SchemaNode | undefined
    node = nonNull(schemas, node)
  }
  return node
}

/** The record schema: the items of the records array, or the records schema itself. */
function recordSchema(schemas: Record<string, SchemaNode>, output: Output): SchemaNode | undefined {
  const node = recordsSchema(schemas, output)
  return isObject(node) && node.items !== undefined ? nonNull(schemas, node.items as SchemaNode) : node
}

/**
 * The schema a field path names: a member the record schema declares, reached through an array only with `[]`; a
 * last step without `[]` may name a whole array (Annex F4). Undefined when the path is not declared.
 */
function pathNode(schemas: Record<string, SchemaNode>, record: SchemaNode | undefined, path: string): SchemaNode | undefined {
  let node = record
  const steps = parseFieldPath(path)
  if (!steps) return undefined
  for (const [i, step] of steps.entries()) {
    const props = isObject(node) && isObject(node.properties) ? node.properties : undefined
    if (!props || !(step.name in props)) return undefined
    node = nonNull(schemas, props[step.name] as SchemaNode)
    const isArray = isObject(node) && (typesOf(node).includes("array") || node.items !== undefined)
    if (step.array !== isArray && (step.array || i < steps.length - 1)) return undefined
    // Only an explicit `[]` descends into the items: a last step without it names the whole array (Annex F4).
    if (step.array && isObject(node)) node = nonNull(schemas, node.items as SchemaNode)
  }
  return node ?? true
}
const pathDeclared = (schemas: Record<string, SchemaNode>, record: SchemaNode | undefined, path: string) =>
  pathNode(schemas, record, path) !== undefined

/** A map (Annex F3): an object schema whose `additionalProperties` is a schema (`true` included) and whose `properties` is absent or empty. */
const isMap = (node: SchemaNode | undefined) =>
  isObject(node) &&
  (node.properties === undefined || (isObject(node.properties) && Object.keys(node.properties).length === 0)) &&
  (isObject(node.additionalProperties) || node.additionalProperties === true)

/** The declared map path a selected path extends by one key, if it is a map-key selection (Annex F3). */
function mapKeyOf(doc: CommandDoc, output: Output, path: string): string | undefined {
  const steps = parseFieldPath(path)
  if (!steps || steps.length < 2 || steps.at(-1)?.array) return undefined
  const record = recordSchema(doc.schemas, output)
  const declared = [...(output.fields?.paths ?? []), ...(output.fields?.keep ?? [])]
  const prefix = JSON.stringify(steps.slice(0, -1).map((s) => [s.name, s.array]))
  return declared.find((d) => {
    const ds = parseFieldPath(d)
    return ds && JSON.stringify(ds.map((s) => [s.name, s.array])) === prefix && isMap(pathNode(doc.schemas, record, d))
  })
}

/**
 * The output schema with `required` reduced in every object cut node along the kept paths (Annex F5). Cut nodes are
 * inlined (cloned) so shared definitions are not changed, and null-admitting unions are kept around the projected
 * branch.
 */
function projectedSchema(doc: CommandDoc, output: Output, trie: Trie): z.ZodType {
  return commandSchema(doc, output.schemaRef, (schemas) => {
    const project = (node: SchemaNode | undefined, keep: Trie): SchemaNode | undefined => {
      const target = structuredClone(deref(schemas, node))
      if (!isObject(target)) return target
      if (Array.isArray(target.anyOf)) {
        target.anyOf = target.anyOf.map((b) => (isObject(b) && b.type === "null" ? b : (project(b as SchemaNode, keep) as JsonValue)))
        return target
      }
      if (target.items !== undefined) {
        target.items = project(target.items as SchemaNode, keep) as JsonValue
        return target
      }
      if (Array.isArray(target.required)) target.required = target.required.filter((r) => keep.has(String(r)))
      const props = isObject(target.properties) ? target.properties : {}
      for (const [member, child] of keep) if (child !== WHOLE && member in props) props[member] = project(props[member] as SchemaNode, child) as JsonValue
      return target
    }
    // Clone along the records pointer without reducing anything above the records, then project from there.
    const descend = (node: SchemaNode | undefined, segments: string[]): SchemaNode | undefined => {
      if (!segments.length) return project(node, trie)
      const target = structuredClone(deref(schemas, node))
      if (!isObject(target)) return target
      if (Array.isArray(target.anyOf)) {
        target.anyOf = target.anyOf.map((b) => (isObject(b) && b.type === "null" ? b : (descend(b as SchemaNode, segments) as JsonValue)))
        return target
      }
      const props = isObject(target.properties) ? target.properties : {}
      const [head, ...tail] = segments
      if (head in props) props[head] = descend(props[head] as SchemaNode, tail) as JsonValue
      return target
    }
    const name = refName(output.schemaRef)
    schemas[name] = descend(schemas[name], decodePointer(output.fields?.records ?? "")) ?? schemas[name]
  })
}

// ---- the 1.4 form of a command document (spec 9.3, 9.5, 9.9.2, Annex S2 rules 16 and 17) ----
/** The options an example tool's commands share (spec 9.3). */
type Tree = { options: Map<string, RawArg> }
const trees = new Map<string, Tree>()
/** The schemas answer of each command, by `<tool> <command>` (spec 9.9.3). */
const schemasAnswers = new Map<string, { schemas: Record<string, SchemaNode>; rejects?: string[][] }>()
const pathOf = (x: { command: string; path?: string[] }) => x.path ?? x.command.split(" ")

/** What an argument's `default` is when its document leaves it out (spec 9.5): `false` for a switch, `0` for a count. */
const defaultFor = (valueType: string): JsonValue => (valueType === "switch" ? false : valueType === "count" ? 0 : null)

/** An argument with every member its document leaves at the default stated (spec 9.5); a count is repeatable by definition. */
function fullArg(a: RawArg): Arg {
  const valueType = a.valueType ?? "string"
  return {
    ...a,
    valueType,
    required: a.required ?? false,
    repeatable: valueType === "count" ? true : (a.repeatable ?? false),
    variadic: a.variadic ?? false,
    flagOnly: a.flagOnly ?? false,
    default: a.default === undefined ? defaultFor(valueType) : a.default,
  }
}

/**
 * The reserved options (spec 4.5) with their fixed shape (Annex S2 rule 8), which a 1.4 command may name without a tree
 * entry. The flag-only ones are `json`, `input`, `commit`, `plan-digest` and, since 1.2, `limit`, `cursor`, `all`,
 * `fields`. `--dry-run` is a switch (spec 11.10); rule 8 gives it no other shape.
 */
const RESERVED_OPTIONS: Record<string, RawArg> = {
  json: { name: "json", valueType: "switch", flagOnly: true },
  input: { name: "input", flagOnly: true },
  commit: { name: "commit", valueType: "switch", flagOnly: true },
  "plan-digest": { name: "plan-digest", flagOnly: true },
  "dry-run": { name: "dry-run", valueType: "switch" },
  limit: { name: "limit", valueType: "integer", flagOnly: true },
  cursor: { name: "cursor", flagOnly: true },
  all: { name: "all", valueType: "switch", flagOnly: true },
  fields: { name: "fields", flagOnly: true },
  operation: { name: "operation" },
}
/** The reserved options a 1.4 document implies, and so does not list, neither as an object nor as a name (spec 9.5). */
function impliedOptionNames(doc: RawCommandDoc): string[] {
  return ["json", ...(doc.input ? ["input"] : []), ...(doc.outputs.some((o) => o.fields) ? ["fields"] : [])]
}

/**
 * The codes that may be finer replacements of `USAGE` (spec 7.3.2): registered, exit 2, not a core code, with the
 * condition `INVALID` or `REQUIRED`. The registry does not say which of them a tool uses in place of `USAGE`, so a 1.4
 * command document may list them or leave them out (spec 9.5); either is accepted.
 */
function usageReplacements(tool: string): string[] {
  return (registries.get(tool) ?? [])
    .filter((e) => e.exit === 2 && !RESERVED[e.code] && /_(INVALID|REQUIRED)$/.test(e.code))
    .map((e) => e.code)
}

/** The error codes a 1.4 document implies, and so does not list (spec 9.5), given its full option set. */
function impliedCodes(doc: RawCommandDoc, optionNames: string[], tool: string): string[] {
  return [
    "USAGE",
    "INTERNAL",
    ...(doc.input ? ["INPUT_INVALID", "INPUT_CONFLICT", "INPUT_TOO_LARGE"] : []),
    ...(doc.input?.batch ? ["BATCH_INCOMPLETE"] : []),
    ...(optionNames.includes("commit") ? ["PLAN_STALE"] : []),
    ...(optionNames.includes("operation") ? ["OPERATION_REUSED"] : []),
    ...(optionNames.includes("cursor") ? ["CURSOR_INVALID"] : []),
  ]
}

/**
 * The command document as every rule reads it. Before 1.4 it is the document itself with its defaults stated. In 1.4
 * its options are the implied reserved ones, the tree and reserved options it names and its own, its `errors` add the
 * implied codes, its validators' `rejects` and its schemas are those of its schemas answer. Problems with the names
 * are reported here.
 */
function resolveCommand(raw: RawCommandDoc, tool: string, v14: boolean, problems: string[]): CommandDoc {
  const tree = trees.get(tool)
  const options: Arg[] = []
  const named: string[] = []
  const given = new Set<string>()
  const implied = impliedOptionNames(raw)
  for (const o of raw.options ?? []) {
    if (typeof o !== "string") {
      if (v14 && given.has(o.name)) problems.push(`option --${o.name} is given twice in the options of ${raw.command} (Annex S2 rule 17)`)
      else options.push(fullArg(o))
      given.add(o.name)
    } else if (v14) {
      const shared = tree?.options.get(o)
      const reserved = Object.prototype.hasOwnProperty.call(RESERVED_OPTIONS, o) ? RESERVED_OPTIONS[o] : undefined
      if (given.has(o)) problems.push(`option --${o} is given twice in the options of ${raw.command} (Annex S2 rule 17)`)
      else if (shared) {
        options.push(fullArg(shared))
        named.push(o)
      } else if (!reserved) problems.push(`option name ${o} in ${raw.command} names no option of the tree of ${tool} and no reserved option (spec 9.5, Annex S2 rule 17)`)
      else if (implied.includes(o)) continue // checkV14Command reports it; the implied option is added below
      else options.push(fullArg(reserved))
      given.add(o)
    }
  }
  let errors = raw.errors ?? []
  const answer = v14 ? schemasAnswers.get(`${tool} ${raw.command}`) : undefined
  if (v14) {
    for (const name of implied) if (!given.has(name)) options.push(fullArg(RESERVED_OPTIONS[name]))
    errors = [...new Set([...errors, ...impliedCodes(raw, options.map((o) => o.name), tool), ...usageReplacements(tool)])]
  }
  return {
    command: raw.command,
    path: pathOf(raw),
    operands: (raw.operands ?? []).map(fullArg),
    options,
    constraints: raw.constraints,
    validators: raw.validators?.map((v, i) => ({ ...v, rejects: v14 ? (answer?.rejects?.[i] ?? []) : (v.rejects ?? []) })),
    errors,
    outputs: raw.outputs.map((o) => ({ ...o, kind: o.kind ?? "report", schemaVersion: o.schemaVersion ?? "1.0" })),
    input: raw.input && { ...raw.input, batch: raw.input.batch ?? false },
    examples: raw.examples,
    schemas: v14 ? (answer?.schemas ?? {}) : (raw.schemas ?? {}),
    named,
    fragment: v14 && raw.input ? deriveFragment(raw, tree?.options ?? new Map()) : undefined,
  }
}

const INTEGER_STRING = "^-?(0|[1-9][0-9]*)$"
const NUMBER_STRING = "^-?(0|[1-9][0-9]*)(\\.[0-9]+)?([eE][+-]?[0-9]+)?$"
/** The `--input` values of spec 9.7.2 for one argument's valueType, as JSON Schema. */
function documentValueSchema(a: Arg): JsonObject {
  switch (a.valueType) {
    case "switch": return { type: "boolean" }
    case "count": return { type: "integer", minimum: 0 }
    case "integer": return { anyOf: [{ type: "integer" }, { type: "string", pattern: INTEGER_STRING }] }
    case "number": return { anyOf: [{ type: "number" }, { type: "string", pattern: NUMBER_STRING }] }
    case "enum": return { enum: a.possibleValues ?? [] }
    case "json": return { not: { type: "null" } }
    default: return { type: "string" }
  }
}

/**
 * The fragment schema of one `--input` document, derived as spec 9.9.2 says: an object with no `required` and
 * `additionalProperties: false` whose properties are `operands` (an array of operand values, at least one, at most
 * one per operand unless the last is variadic) and the camelCase name of every option that is not flag-only, each
 * admitting the `--input` values of 9.7.2 (an array of them when repeatable). Domains are not part of it.
 */
function deriveFragment(doc: RawCommandDoc, treeOptions: Map<string, RawArg>): JsonObject {
  const operands = (doc.operands ?? []).map(fullArg)
  const properties: JsonObject = {}
  const last = operands.at(-1)
  if (last) {
    const fixed = last.variadic ? operands.slice(0, -1) : operands
    properties.operands = {
      type: "array",
      minItems: 1,
      ...(last.variadic ? {} : { maxItems: operands.length }),
      ...(fixed.length ? { prefixItems: fixed.map(documentValueSchema) } : {}),
      items: last.variadic ? documentValueSchema(last) : false,
    }
  }
  for (const o of doc.options ?? []) {
    const raw = typeof o === "string" ? (treeOptions.get(o) ?? RESERVED_OPTIONS[o]) : o
    if (!raw) continue
    const a = fullArg(raw)
    if (a.flagOnly) continue
    const value = documentValueSchema(a)
    properties[camel(a.name)] = a.repeatable && a.valueType !== "count" ? { type: "array", items: value } : value
  }
  return { type: "object", additionalProperties: false, properties }
}

/** The validator of a command's fragment schema: derived in 1.4, the declared `input.schemaRef` before. */
const fragmentValidators = new WeakMap<CommandDoc, z.ZodType>()
function fragmentValidator(doc: CommandDoc): z.ZodType {
  let v = fragmentValidators.get(doc)
  if (!v) {
    v = doc.fragment ? compileSchema(doc.fragment) : commandSchema(doc, doc.input?.schemaRef ?? "")
    fragmentValidators.set(doc, v)
  }
  return v
}

/** The refs a command document names (spec 9.9.3); before 1.4 also its declared fragment schema. */
const refsOf = (doc: CommandDoc): string[] =>
  [...doc.outputs.flatMap((o) => [o.schemaRef, o.eventRef]), doc.input?.schemaRef, doc.input?.argumentsRef].filter((r): r is string => typeof r === "string")

/**
 * The schemas the refs reach, directly and through `#/schemas/<Name>` references (spec 9.9.3): those `schemas` holds,
 * and the names it lacks.
 */
function reachedSchemas(schemas: Record<string, SchemaNode>, refs: string[]): { reached: Set<string>; missing: Set<string> } {
  const reached = new Set<string>()
  const missing = new Set<string>()
  const visit = (node: JsonValue) => {
    if (Array.isArray(node)) return node.forEach(visit)
    if (!isObject(node)) return
    for (const [k, v] of Object.entries(node)) {
      if (k === "$ref" && typeof v === "string" && v.startsWith("#/schemas/")) enter(refName(v))
      else visit(v)
    }
  }
  const enter = (name: string) => {
    if (reached.has(name) || missing.has(name)) return
    if (!Object.prototype.hasOwnProperty.call(schemas, name)) return void missing.add(name)
    reached.add(name)
    visit(schemas[name])
  }
  refs.forEach((r) => enter(refName(r)))
  return { reached, missing }
}

/** Annex S2 rule 13: each `rejects` invocation of a validator passes every requirement, constraint and domain and is no example. */
function rejectsProblems(doc: CommandDoc, tool: string, lines: string[], problems: string[]) {
  for (const line of lines) {
    if (doc.examples.includes(line)) problems.push(`validator rejects example ${JSON.stringify(line)} is also a valid example`)
    const before: string[] = []
    parseInvocation(doc, tool, line, before, false)
    if (before.length) problems.push(`validator rejects example fails before the validator: ${before[0]}`)
  }
}

/**
 * A schemas answer (spec 9.9.3): it holds every schema the command's refs reach, each compiles, nothing else is held but
 * `Input` (the derived fragment schema, exactly, when the command has `input`), and `rejects` has one list per validator.
 */
function schemasAnswerProblems(data: { command: string; schemas: Record<string, SchemaNode>; rejects?: string[][] }, tool: string, problems: string[]) {
  const doc = commandDocs.get(`${tool} ${data.command}`)
  if (!doc) return void problems.push(`no command document of ${data.command} among the examples of ${tool}, so its refs are unknown (spec 9.9.3)`)
  const refs = refsOf(doc)
  const { reached, missing } = reachedSchemas(data.schemas, refs)
  if (refs.some((r) => refName(r) === "Input")) problems.push(`a ref of ${data.command} names Input, which the schemas answer keeps for the derived fragment schema (spec 9.9.3)`)
  for (const name of missing) problems.push(`schema ${name}, which the refs of ${data.command} reach, is not in its schemas answer (spec 9.9.3)`)
  for (const name of Object.keys(data.schemas)) if (!reached.has(name) && !(name === "Input" && doc.input)) problems.push(`schemas.${name} is reached by no ref of ${data.command} (spec 9.9.3)`)
  if (doc.input) {
    if (!Object.prototype.hasOwnProperty.call(data.schemas, "Input")) problems.push(`the schemas answer of ${data.command} lacks Input, the derived fragment schema of its input (spec 9.9.3, Annex S2 rule 2)`)
    else if (!doc.fragment || !jsonEqual(data.schemas.Input as JsonValue, doc.fragment)) problems.push(`schemas.Input of ${data.command} differs from the fragment schema derived from its operands and options (spec 9.9.2, 9.9.3)`)
  }
  const validators = doc.validators?.length ?? 0
  if (validators && data.rejects?.length !== validators) problems.push(`the schemas answer of ${data.command} must hold one rejects list per validator (${validators}), in order (spec 9.9.3, Annex S2 rule 2)`)
  if (!validators && data.rejects) problems.push(`the schemas answer of ${data.command} holds rejects, but the command has no validators (spec 9.9.3)`)
  for (const lines of data.rejects ?? []) rejectsProblems(doc, tool, lines, problems)
  for (const name of Object.keys(data.schemas)) {
    try {
      commandSchema(data, `#/schemas/${name}`)
    } catch (e) {
      const message = (e as Error).message.split("\n")[0]
      if (!missing.size || !message.includes("resolve reference")) problems.push(`schemas.${name} does not compile: ${message}`)
    }
  }
}

// The schema's own statement of the defaults and of the members only earlier minors carry (spec 15.6).
const schemaMembers = (def: string): Record<string, JsonObject> => (isObject(docDefs[def]?.properties) ? (docDefs[def].properties as Record<string, JsonObject>) : {})

/**
 * Annex S2 rules 16 and 17 for one object of a 1.4 document, `def` its entry in schema-doc.schema.json: it carries no
 * member that `x-atip-until` retires and none whose value is the default the schema states (or `defaults` overrides).
 */
function v14MemberProblems(def: string, node: object, at: string, problems: string[], defaults: Record<string, JsonValue> = {}) {
  for (const [k, member] of Object.entries(schemaMembers(def)))
    if (member["x-atip-until"] !== undefined && k in node) problems.push(`${at}: ${k} is only in documents of 1.0-1.3, and a 1.4 document does not carry it (spec 15.6, Annex S2 rule 16)`)
  for (const [k, v] of Object.entries(node)) {
    const d = k in defaults ? defaults[k] : schemaMembers(def)[k]?.default
    if (d !== undefined && jsonEqual(v as JsonValue, d)) problems.push(`${at}: ${k} is ${JSON.stringify(v)}, its default, so a 1.4 document leaves it out (spec 9.5, Annex S2 rule 17)`)
  }
}

/** `v14MemberProblems` for an operand or an option: its `default`, `valueName` and (on a count) `repeatable` have their own defaults. */
function argumentDefaultProblems(def: "operand" | "option", a: RawArg, at: string, problems: string[]) {
  const valueType = a.valueType ?? "string"
  v14MemberProblems(def, a, at, problems, { default: defaultFor(valueType), valueName: a.name.toUpperCase().replace(/-/g, "_") })
  if (valueType === "count" && a.repeatable !== undefined) problems.push(`${at}: a count is repeatable by definition, and a 1.4 document does not say so (spec 9.5, Annex S2 rule 17)`)
}

/** Annex S2 rules 4, 16 and 17 for a command document that declares 1.4. */
function checkV14Command(raw: RawCommandDoc, doc: CommandDoc, tool: string, problems: string[]) {
  const tree = trees.get(tool)
  if (!tree) problems.push(`no tree example of ${tool}, so the shared and implied options of ${raw.command} cannot be read (spec 9.3)`)
  if (!schemasAnswers.has(`${tool} ${raw.command}`)) problems.push(`no schemas answer example of ${raw.command}, where its refs resolve (spec 9.9.3)`)
  v14MemberProblems("command", raw, raw.command, problems)
  raw.outputs.forEach((o, i) => v14MemberProblems("output", o, `${raw.command} output ${i}`, problems))
  if (raw.input) v14MemberProblems("input", raw.input, `${raw.command} input`, problems)
  for (const a of raw.operands ?? []) argumentDefaultProblems("operand", a, `${raw.command} operand ${a.name}`, problems)
  for (const o of raw.options ?? []) if (typeof o !== "string") argumentDefaultProblems("option", o, `${raw.command} option ${o.name}`, problems)
  // Spec 9.5, 9.8.2: a 1.4 validator carries no `rejects`; the schemas answer does.
  raw.validators?.forEach((v, i) => v14MemberProblems("validator", v, `${raw.command} validator ${i}`, problems))
  // Spec 9.5: the reserved options the document implies are not listed, and those it does not imply are not offered.
  const implied = impliedOptionNames(raw)
  for (const o of raw.options ?? []) {
    const name = typeof o === "string" ? o : o.name
    if (implied.includes(name)) problems.push(`${raw.command} lists --${name}, which its document implies (spec 9.5, Annex S2 rule 4)`)
    else if (name === "input" || name === "fields") problems.push(`${raw.command} lists --${name}, but its document declares no ${name === "input" ? "input" : "output with fields"} (spec 9.5)`)
  }
  const impliedErrors = impliedCodes(raw, doc.options.map((o) => o.name), tool)
  for (const code of raw.errors ?? [])
    if (impliedErrors.includes(code)) problems.push(`${raw.command} lists ${code} in errors, which its document implies (spec 9.5, Annex S2 rule 4)`)
}

// Members a document of 1.0-1.3 carries and the schema no longer requires, because a 1.4 document leaves them out
// (spec 15.6, 15.7): the `required` lists of the schema before 1.4.
const LEGACY_REQUIRED: Record<string, string[]> = {
  treeEntry: ["path", "kind"],
  group: ["path"],
  command: ["path", "operands", "options", "errors", "schemas"],
  operand: ["valueName", "valueType", "required", "variadic", "default"],
  option: ["valueType", "required", "repeatable", "default"],
  output: ["kind", "schemaVersion"],
  input: ["option", "schemaRef", "batch"],
  validator: ["rejects"],
}

/** A document of 1.0-1.3 keeps every member it carried before 1.4, and uses nothing that is since 1.4. */
function legacyProblems(data: SchemaData, minor: string, problems: string[]) {
  const need = (def: string, node: object, at: string) => {
    for (const k of LEGACY_REQUIRED[def]) if (!(k in node)) problems.push(`${at} lacks ${k}, which a document of 1.0-1.3 carries (spec 15.7)`)
  }
  const since14 = (what: string) => problems.push(`${what} is since 1.4, but the document declares ${minor} (Annex S2 rule 16)`)
  if (data.kind === "schemas") since14("data.kind schemas")
  if (data.kind === "tree" && data.options) since14("the tree's options")
  if (data.kind === "group") need("group", data, `group ${data.command}`)
  if (data.kind === "tree" || data.kind === "group") for (const e of data.commands) need("treeEntry", e, `tree entry ${e.command}`)
  if (data.kind !== "command") return
  const at = data.command
  need("command", data, at)
  data.validators?.forEach((v, i) => need("validator", v, `${at} validator ${i}`))
  for (const a of data.operands ?? []) need("operand", a, `${at} operand ${a.name}`)
  for (const o of data.options ?? []) {
    if (typeof o === "string") {
      since14(`the option name ${o} in ${at}`)
      continue
    }
    need("option", o, `${at} option ${o.name}`)
    if (o.valueType !== "switch" && o.valueType !== "count" && !("valueName" in o)) problems.push(`${at} option ${o.name} lacks valueName, which a document of 1.0-1.3 carries (spec 15.7)`)
  }
  data.outputs.forEach((o, i) => need("output", o, `${at} output ${i}`))
  if (data.input) need("input", data.input, `${at} input`)
  // Annex S2 rule 5 before 1.4: `input` is present exactly when `--input` is listed.
  const listsInput = (data.options ?? []).some((o) => typeof o !== "string" && o.name === "input")
  if (listsInput !== (data.input !== undefined)) problems.push(`${at}: input is present exactly when --input is listed (Annex S2 rule 5)`)
}

// ---- self-description (Annex S2) ----
/**
 * Whether a domain pattern can match a value containing ",": one of its atoms (a literal, an escape, a property, a
 * class) matches ",". Quantifier braces are skipped. Errs only towards true (`[,]{0}`), as the Rust crate's check does.
 */
function patternAdmitsComma(pattern: string): boolean {
  const cps = [...pattern.replace(/^\^/, "").replace(/\$$/, "")]
  const atoms: string[] = []
  for (let i = 0; i < cps.length; i++) {
    if (cps[i] === "\\") {
      if (cps[i + 1] === "p" || cps[i + 1] === "P") {
        const end = cps.indexOf("}", i)
        atoms.push(cps.slice(i, end + 1).join(""))
        i = end
      } else atoms.push(cps.slice(i, i + 2).join("")), i++
    } else if (cps[i] === "[") {
      let j = i + 1
      while (j < cps.length && cps[j] !== "]") j += cps[j] === "\\" ? 2 : 1
      atoms.push(cps.slice(i, j + 1).join(""))
      i = j
    } else if (cps[i] === "{") i = cps.indexOf("}", i)
    else if (!"()|*+?".includes(cps[i])) atoms.push(cps[i])
  }
  return atoms.some((atom) => new RegExp(`^(?:${atom})$`, "u").test(","))
}

/**
 * Annex S2 rule 18 (and rule 16 for the member): `commaList` is since 1.6, on a repeatable option whose valueType is
 * string, integer, number, path or enum, none of whose values can contain ",": no possible value, no default element,
 * and a string or path comma list has a domain pattern that cannot match "," (spec 9.7.6).
 */
function commaListProblems(o: RawArg, at: string, minor: string, problems: string[]) {
  if (o.commaList === undefined) return
  if (!atLeast(minor, COMMA_LIST_SINCE)) problems.push(`${at}: commaList is since ${COMMA_LIST_SINCE}, but the document declares contract ${minor} (Annex S2 rule 16)`)
  if (!o.commaList) return
  const a = fullArg(o)
  if (!a.repeatable || !["string", "integer", "number", "path", "enum"].includes(a.valueType))
    problems.push(`${at}: commaList on a ${a.repeatable ? "" : "non-repeatable "}${a.valueType} option (Annex S2 rule 18)`)
  for (const v of a.possibleValues ?? []) if (v.includes(",")) problems.push(`${at}: possible value ${JSON.stringify(v)} contains "," and a comma list can never give it (Annex S2 rule 18)`)
  for (const v of Array.isArray(a.default) ? a.default : []) if (typeof v === "string" && v.includes(",")) problems.push(`${at}: default element ${JSON.stringify(v)} contains "," (Annex S2 rule 18)`)
  const pattern = a.domain?.pattern
  if ((a.valueType === "string" || a.valueType === "path") && (typeof pattern !== "string" || patternAdmitsComma(pattern)))
    problems.push(`${at}: a ${a.valueType} comma list needs a domain pattern that admits no "," (Annex S2 rule 18)`)
}

/** The group of a command for Annex S1 item 4: its path without the final word, the verb; "" for a one-word path. */
const groupOf = (doc: CommandDoc) => doc.path.slice(0, -1).join(" ")

/**
 * Annex S1 item 4 between `doc` and the tool's other command documents: an option name has one `valueName` and
 * `valueType`. Shared tree options are one definition and are not compared. When both documents declare 1.6 or later
 * the rule holds within a group; across groups the same name with the same `valueName` keeps one `valueType`, and a
 * different `valueName` is a different meaning, which is allowed. Otherwise it holds tool-wide.
 */
function oneMeaningProblems(doc: CommandDoc, tool: string, minor: string, problems: string[]) {
  // An option of the command's own that takes a shared option's name keeps its value name and value type (9.5).
  const shared = trees.get(tool)?.options ?? new Map<string, RawArg>()
  for (const o of doc.options) {
    const s = shared.get(o.name)
    if (!s || doc.named.includes(o.name)) continue
    const own = o as RawArg & { valueName?: string }
    const a = fullArg(s) as Arg & { valueName?: string }
    const name = (x: { valueName?: string; name: string }) => x.valueName ?? x.name.toUpperCase().replace(/-/g, "_")
    if (name(own) !== name(a) || o.valueType !== a.valueType)
      problems.push(`--${o.name} is ${name(own)} ${o.valueType} here and ${name(a)} ${a.valueType} as the tree's shared option (Annex S1 item 4)`)
  }
  for (const [key, other] of commandDocs) {
    if (!key.startsWith(`${tool} `) || other.command === doc.command) continue
    const grouped = atLeast(minor, GROUP_MEANING_SINCE) && atLeast(commandMinors.get(key) ?? "1.0", GROUP_MEANING_SINCE)
    const sameGroup = groupOf(doc) === groupOf(other)
    for (const o of doc.options) {
      if (doc.named.includes(o.name)) continue
      const p = other.options.find((x) => x.name === o.name && !other.named.includes(x.name))
      if (!p) continue
      const valueName = (a: Arg) => (a as RawArg & { valueName?: string }).valueName ?? a.name.toUpperCase().replace(/-/g, "_")
      // A switch or a count has no value name to mark another meaning: it keeps one tool-wide.
      const valueless = (a: Arg) => a.valueType === "switch" || a.valueType === "count"
      if (grouped && !sameGroup && !valueless(o) && !valueless(p)) {
        if (valueName(o) === valueName(p) && o.valueType !== p.valueType)
          problems.push(`--${o.name} ${valueName(o)} is ${o.valueType} here and ${p.valueType} in ${other.command}: the same value name across groups is the same meaning (Annex S1 item 4)`)
      } else if (valueName(o) !== valueName(p) || o.valueType !== p.valueType)
        problems.push(`--${o.name} is ${valueName(o)} ${o.valueType} here and ${valueName(p)} ${p.valueType} in ${other.command}${grouped ? `, in the same group ${JSON.stringify(groupOf(doc))}` : ""} (Annex S1 item 4)`)
    }
  }
}

function checkCommandDoc(raw: RawCommandDoc, tool: string, problems: string[], v11: boolean, v12: boolean, v14: boolean, minor: string) {
  const doc = resolveCommand(raw, tool, v14, problems)
  if (v14) checkV14Command(raw, doc, tool, problems)
  const all = [...doc.operands, ...doc.options]
  // Rule 9: names and short letters are unique.
  const names = new Set<string>()
  for (const a of all) {
    if (names.has(a.name)) problems.push(`duplicate argument name ${a.name}`)
    names.add(a.name)
  }
  const shorts = doc.options.flatMap((o) => (o.short ? [o.short] : []))
  if (new Set(shorts).size !== shorts.length) problems.push("duplicate short option letter")
  // Rule 18.
  for (const o of doc.options) commaListProblems(o, `option --${o.name}`, minor, problems)
  oneMeaningProblems(doc, tool, minor, problems)
  // Rule 1.
  if (doc.command !== doc.path.join(" ")) problems.push(`command ${doc.command} is not path ${doc.path.join(" ")}`)
  // Rule 2: refs resolve by membership; every schema compiles; outputs do not share a schemaRef.
  const refs = [...doc.outputs.flatMap((o) => [o.schemaRef, o.eventRef]), doc.input?.schemaRef, doc.input?.argumentsRef]
  for (const ref of refs) if (ref && !hasSchema(doc, ref)) problems.push(`${ref} does not resolve in schemas`)
  if (!v14) for (const name of Object.keys(doc.schemas)) {
    try {
      commandSchema(doc, `#/schemas/${name}`)
    } catch (e) {
      problems.push(`schemas.${name} does not compile: ${(e as Error).message.split("\n")[0]}`)
    }
  }
  const outputRefs = doc.outputs.map((o) => o.schemaRef)
  if (new Set(outputRefs).size !== outputRefs.length) problems.push("two outputs share a schemaRef")
  // Rule 3: defaults valid and in their domains; domains within the profile of Annex V1.
  for (const a of all) {
    if (a.valueType === "enum" && a.default !== null)
      for (const d of [a.default].flat()) if (!a.possibleValues?.includes(String(d))) problems.push(`default ${d} of ${a.name} not in possibleValues`)
    if (a.domain) {
      const before = problems.length
      domainProblems(a, a.domain, `the domain of ${a.name}`, minor, problems)
      if (problems.length > before) continue
      try {
        domainOf(a)
      } catch (e) {
        problems.push(`the domain of ${a.name} does not compile: ${(e as Error).message.split("\n")[0]}`)
        continue
      }
    }
    // A count's default is one integer, not an array (9.7.2), and is checked like any other (S2).
    const defaults = a.default === null ? [] : a.valueType !== "count" && (a.repeatable || a.variadic) && Array.isArray(a.default) ? a.default : [a.default]
    for (const d of defaults) checkValue(`default of ${a.name}`, a, d, problems)
  }
  // Rule 4.
  const relations = new Map<string, number>()
  for (const [index, c] of (doc.constraints ?? []).entries()) {
    for (const n of [...(c.names ?? []), ...(c.if ? [c.if.name] : []), ...(c.then ?? [])])
      if (!names.has(n)) problems.push(`constraint names unknown argument ${n}`)
    const target = c.if && all.find((a) => a.name === c.if?.name)
    if (target && c.if?.in) {
      if (target.valueType === "switch" || target.valueType === "count") problems.push(`constraint uses in on ${target.valueType} ${target.name}`)
      else for (const v of c.if.in) checkValue(`constraint value for ${target.name}`, target, v, problems)
    }
    if (c.code && !doc.errors.includes(c.code)) problems.push(`constraint code ${c.code} not in errors`)
    // The same relation twice, whatever the order of its names or values and whatever its code (9.8.1).
    const sorted = (xs: JsonValue[] | undefined) => xs && [...xs].map((x) => JSON.stringify(normalise(target?.valueType ?? "string", x))).sort()
    const key = JSON.stringify([c.rule, sorted(c.names), c.if?.name, sorted(c.if?.in), sorted(c.then)])
    const earlier = relations.get(key)
    if (earlier !== undefined) problems.push(`constraint ${index} repeats constraint ${earlier} (spec 9.8.1)`)
    else relations.set(key, index)
  }
  // Rule 4: before 1.4 a command lists the reserved code of each feature it offers (7.3.1); a 1.4 document lists none (above).
  const has = (name: string) => doc.options.some((o) => o.name === name)
  const featureCodes: [boolean, string[]][] = [
    [doc.input !== undefined, ["INPUT_INVALID", "INPUT_CONFLICT", "INPUT_TOO_LARGE"]],
    [doc.input?.batch === true, ["BATCH_INCOMPLETE"]],
    [has("commit"), ["PLAN_STALE"]],
    [has("operation"), ["OPERATION_REUSED"]],
    [has("cursor"), ["CURSOR_INVALID"]],
  ]
  if (!v14) for (const [offered, codes] of featureCodes) if (offered) for (const c of codes) if (!doc.errors.includes(c)) problems.push(`${doc.command} offers the feature of ${c} but does not list it in errors (spec 7.3.1)`)
  // Rule 13: stateless validators (9.8.2).
  for (const v of doc.validators ?? []) {
    for (const n of v.arguments) if (!names.has(n)) problems.push(`validator names unknown argument ${n}`)
    if (!doc.errors.includes(v.code)) problems.push(`validator code ${v.code} not in errors`)
    const entry = registered(tool, v.code)
    if (entry && entry.exit !== 2) problems.push(`validator code ${v.code} exits ${entry.exit}, not 2 (spec 9.8.2)`)
    if (!v14) rejectsProblems(doc, tool, v.rejects, problems) // since 1.4 the schemas answer's lists are checked (`schemasAnswerProblems`)
  }
  // Rule 6.
  const keys = doc.outputs.map((o) => `${o.batch ? "batch" : ""}|${o.when ?? ""}`)
  if (new Set(keys).size !== keys.length) problems.push("outputs not distinguished by when or batch")
  // Rule 8.
  const reservedShape: Record<string, string> = {
    json: "switch", commit: "switch", all: "switch", input: "string", "plan-digest": "string",
    cursor: "string", fields: "string", operation: "string", limit: "integer",
  }
  for (const o of doc.options) {
    if (reservedShape[o.name] && o.valueType !== reservedShape[o.name]) problems.push(`reserved option --${o.name} must be ${reservedShape[o.name]}`)
    if (FLAG_ONLY.includes(o.name) && o.flagOnly !== true) problems.push(`--${o.name} must be flagOnly`)
    if (v12 && FLAG_ONLY_SINCE_12.includes(o.name) && o.flagOnly !== true)
      problems.push(`--${o.name} must be flagOnly in a document that declares 1.2 (spec 10.6, Annex S2 rule 8)`)
  }
  // Rule 10: before 1.4 the declared fragment contract; in 1.4 the schema is derived (9.9.2).
  if (doc.input && !v14) {
    const fragment = deref(doc.schemas, doc.schemas[refName(doc.input.schemaRef)])
    if (!isObject(fragment)) problems.push("the fragment schema is not an object schema")
    else {
      if (fragment.required !== undefined) problems.push("the fragment schema has a root required list (spec 9.9.2)")
      if (fragment.additionalProperties !== false) problems.push("the fragment schema does not set additionalProperties: false")
      const allowed = new Set(["operands", ...doc.options.filter((o) => !o.flagOnly).map((o) => camel(o.name))])
      for (const key of Object.keys(isObject(fragment.properties) ? fragment.properties : {}))
        if (!allowed.has(key)) problems.push(`the fragment schema has property ${key}, which is not a document key`)
    }
  }
  // Rule 11: fields.
  for (const o of doc.outputs) {
    if (!o.fields) continue
    const record = recordSchema(doc.schemas, o)
    const declared = [...o.fields.paths, ...(o.fields.keep ?? [])]
    // Cut nodes (Annex F5): every schema from the output root to a selectable field. The trie starts with the decoded
    // records segments; below the records it holds every proper ancestor of a declared path and, in a document
    // that declares 1.1, every declared map, whose keys are selectable. A 1.0 document keeps a map whole.
    const ancestors: Trie = new Map()
    for (const p of declared) {
      const names = stepNames(p)
      const map = v11 && isMap(pathNode(doc.schemas, record, p))
      let node = ancestors
      for (const segment of map ? names : names.slice(0, -1)) {
        const existing = node.get(segment)
        const child: Trie = existing instanceof Map ? existing : new Map()
        node.set(segment, child)
        node = child
      }
    }
    const records = decodePointer(o.fields.records)
    const spine = records.reduceRight<Trie>((below, segment) => new Map([[segment, below]]), ancestors)
    let at: SchemaNode | undefined = nonNull(doc.schemas, doc.schemas[refName(o.schemaRef)])
    for (const segment of records) {
      const props = isObject(at) && isObject(at.properties) ? at.properties : undefined
      if (!props || !(segment in props)) {
        problems.push(`fields.records ${o.fields.records} does not lead through declared members`)
        at = undefined
        break
      }
      at = nonNull(doc.schemas, props[segment] as SchemaNode)
    }
    if (at !== undefined) checkCut(doc.schemas, doc.schemas[refName(o.schemaRef)], spine, refName(o.schemaRef), problems)
    for (const d of o.fields.default ?? []) if (!o.fields.paths.includes(d)) problems.push(`fields.default ${d} is not in fields.paths`)
    for (const k of o.fields.keep ?? []) if (o.fields.paths.includes(k)) problems.push(`fields.keep ${k} is also in fields.paths`)
    for (const p of declared) {
      const problem = fieldPathProblem(p)
      if (problem) problems.push(problem)
      else if (!pathDeclared(doc.schemas, record, p)) problems.push(`field path ${p} is not declared by the record schema`)
    }
  }
  // Rules 7 and 12.
  for (const example of doc.examples) parseInvocation(doc, tool, example, problems)
  if (doc.input) {
    const fragment = fragmentValidator(doc)
    const misfit = rejection(fragment, doc.input.example)
    if (misfit !== undefined) problems.push(`input.example fails the fragment schema: ${misfit}`)
    checkArguments(doc, documentArgs(doc, doc.input.example, "/input/example", problems), "input.example", problems)
  }
}

// ---- the contract minor a document declares (spec 15.5, Annex S2 rule 16) ----
const declaredMinor = (meta: Meta) => meta.contractVersion ?? "1.0"
/** Whether the document may use the 1.1 additions; reports a minor this repository does not describe. */
function minorOf(meta: { contractVersion?: string }, problems: string[]): boolean {
  const minor = meta.contractVersion ?? "1.0"
  if (meta.contractVersion === "1.0") problems.push('contractVersion is never written as "1.0": 1.0 is its absence (spec 15.5)')
  else if (!MINORS.includes(minor)) problems.push(`contractVersion ${minor} is not a minor this repository describes (spec 15.5)`)
  return minor !== "1.0"
}
/** Whether the document declares 1.2 or later, so that the rules 1.2 adds for its own documents apply. */
const declares12 = (meta: Meta) => MINORS.indexOf(declaredMinor(meta)) >= MINORS.indexOf("1.2")
/** Whether the document declares 1.3 or later, so that the rules 1.3 adds for its own documents apply (7.2.3, 7.5.2). */
const declares13 = (meta: Meta) => MINORS.indexOf(declaredMinor(meta)) >= MINORS.indexOf("1.3")
/** Whether the document declares 1.4 or later: compact, the 1.4 form of the self-description (spec 5.1, 9). */
const declares14 = (meta: Meta) => MINORS.indexOf(declaredMinor(meta)) >= MINORS.indexOf("1.4")
const since11 = (allowed: boolean, what: string, problems: string[]) =>
  allowed || problems.push(`${what} is since 1.1, but the document declares contract 1.0 (Annex S2 rule 16)`)

// ---- the valid command documents, trees, schemas answers and registries of the examples, by tool ----
const exampleDir = join(repo, "examples")
const readJson = (path: string): unknown => JSON.parse(readFileSync(path, "utf8"))
const commandDocs = new Map<string, CommandDoc>()
const registries = new Map<string, RegistryEntry[]>()
const warningRegistries = new Map<string, WarningEntry[]>()
/** The minor each example tool's build declares, from its schema answers (the fixture's claim, spec 15.5). */
const toolMinors = new Map<string, string>()
const answers = readdirSync(exampleDir)
  .filter((f) => f.startsWith("schema-") && f.endsWith(".json"))
  .map((f) => readJson(join(exampleDir, f)) as { data: SchemaData; meta: Meta })
for (const { data, meta } of answers) {
  if (data.kind === "tree" && !data.query) trees.set(meta.tool, { options: new Map((data.options ?? []).map((o) => [o.name, o])) })
  if (data.kind === "schemas") schemasAnswers.set(`${meta.tool} ${data.command}`, { schemas: data.schemas, rejects: data.rejects })
  if (data.kind === "errors") registries.set(meta.tool, data.errors)
  if (data.kind === "warnings") warningRegistries.set(meta.tool, data.warnings)
  toolMinors.set(meta.tool, declaredMinor(meta))
}
/** The minor each command document of the valid examples declares, by `<tool> <command>` (Annex S1 item 4 depends on it). */
const commandMinors = new Map<string, string>()
for (const { data, meta } of answers)
  if (data.kind === "command") {
    commandDocs.set(`${meta.tool} ${data.command}`, resolveCommand(data, meta.tool, declares14(meta), []))
    commandMinors.set(`${meta.tool} ${data.command}`, declaredMinor(meta))
  }
/** The registry entry of an error code: the tool's own row (with its reasons), else the reserved code's (7.3.1). */
const registered = (tool: string, code: string): RegistryEntry | undefined =>
  registries.get(tool)?.find((e) => e.code === code) ?? (RESERVED[code] ? { code, ...RESERVED[code] } : undefined)
const warningRegistered = (tool: string, code: string) => warningRegistries.get(tool)?.some((e) => e.code === code) ?? false

/**
 * Spec 7.2.3, for a document that declares 1.3: an error code of a registry is a core code or follows the grammar of
 * 7.2.1; its exit is its condition's (7.2.2), and so is its retryability, except that a `FAILED`, `INCOMPLETE` or
 * `TIMEOUT` code may be registered either way.
 */
function codeNameProblems(e: RegistryEntry, problems: string[]) {
  if (RESERVED[e.code]) return
  const condition = CODE_GRAMMAR.exec(e.code)?.[2]
  if (!condition) return void problems.push(`code ${e.code} is neither a core code nor <SUBJECT>_<CONDITION> (spec 7.2.3, Annex S2 rule 14)`)
  const exit = CONDITION_EXIT_1.includes(condition) ? 1 : 2
  if (e.exit !== exit) problems.push(`code ${e.code} is registered with exit ${e.exit}, but its condition ${condition} fixes exit ${exit} (spec 7.2.3)`)
  const retryable = CONDITION_RETRYABLE.includes(condition)
  if (e.retryable !== retryable && !CONDITION_EITHER.includes(condition))
    problems.push(`code ${e.code} is registered retryable: ${e.retryable}, but its condition ${condition} fixes ${retryable} (spec 7.2.3)`)
}

// ---- per-kind checks ----
function checkSchemaAnswer(value: unknown, problems: string[]) {
  const answer = Wire.schemaAnswer.safeParse(value)
  if (!answer.success) {
    // Report the errors of the branch `data.kind` selects, not of every branch.
    const data = value && typeof value === "object" && "data" in value ? value.data : undefined
    const kind = data && typeof data === "object" && "kind" in data ? data.kind : undefined
    const branch = typeof kind === "string" && Object.hasOwn(Wire.documents, kind) ? Wire.documents[kind as keyof typeof Wire.documents] : undefined
    const inBranch = branch && rejection(branch, data)
    return void problems.push(`schema-doc: ${inBranch ? `/data: ${inBranch}` : errorsOf(answer.error)}`)
  }
  const { data, meta } = value as { data: SchemaData; meta: Meta }
  const v11 = minorOf(meta, problems)
  const v14 = declares14(meta)
  checkMeta(meta, v11, problems)
  if (meta.schemaVersion !== declaredMinor(meta))
    problems.push(`a schema answer's schemaVersion ${meta.schemaVersion} is not its contract version ${declaredMinor(meta)} (spec 9.1.2)`)
  if (data.kind === "warnings" || data.kind === "warning") since11(v11, `data.kind ${data.kind}`, problems)
  if (!v14) legacyProblems(data, declaredMinor(meta), problems)
  if (data.kind === "schemas") schemasAnswerProblems(data, meta.tool, problems)
  if (data.kind === "command") {
    for (const o of data.outputs)
      for (const p of [...(o.fields?.paths ?? []), ...(o.fields?.keep ?? []), ...(o.fields?.default ?? [])])
        if (parseFieldPath(p)?.some((s) => s.bracket)) since11(v11, `the bracketed field path ${p}`, problems)
    checkCommandDoc(data, meta.tool, problems, v11, declares12(meta), v14, declaredMinor(meta))
  }
  if (data.kind === "group" && data.command !== pathOf(data).join(" ")) problems.push(`group ${data.command} is not its path ${pathOf(data).join(" ")}`)
  if (data.kind === "group" && v14) v14MemberProblems("group", data, `group ${data.command}`, problems)
  if (data.kind === "tree" && data.pathShape && !atLeast(declaredMinor(meta), PATH_SHAPE_SINCE))
    problems.push(`the tree's pathShape is since ${PATH_SHAPE_SINCE}, but the document declares contract ${declaredMinor(meta)} (spec 4.1.1, Annex S2 rule 16)`)
  if (data.kind === "tree" && data.pathShape)
    for (const entry of data.commands)
      if (entry.command.split(" ").length > data.pathShape.length)
        problems.push(`path ${JSON.stringify(entry.command)} is longer than the tree's pathShape of ${data.pathShape.length} words (Annex S2 rule 19)`)
  if (data.kind === "tree" && v14 && data.options) {
    const optionNames = data.options.map((o) => o.name)
    for (const o of data.options) {
      argumentDefaultProblems("option", o, `tree option ${o.name}`, problems)
      commaListProblems(o, `tree option ${o.name}`, declaredMinor(meta), problems)
    }
    for (const n of new Set(optionNames.filter((n, i) => optionNames.indexOf(n) !== i))) problems.push(`tree option ${n} is defined twice (spec 9.3)`)
    if (!data.query) {
      const used = new Set<string>()
      for (const [key, doc] of commandDocs) if (key.startsWith(`${meta.tool} `)) for (const n of doc.named) used.add(n)
      for (const n of optionNames) if (!used.has(n)) problems.push(`tree option ${n} is named by no command (Annex S2 rule 17)`)
    }
  }
  if (data.kind === "tree" || data.kind === "group") {
    const parent = data.kind === "group" ? pathOf(data) : []
    for (const e of data.commands) {
      const path = pathOf(e)
      if (v14) v14MemberProblems("treeEntry", e, `tree entry ${e.command}`, problems)
      if (e.command !== path.join(" ")) problems.push(`tree entry ${e.command} is not its path`)
      if (parent.length && (path.length !== parent.length + 1 || parent.some((p, i) => path[i] !== p)))
        problems.push(`${e.command} is not a direct child of ${parent.join(" ")}`)
    }
    if (data.kind === "tree" && !data.query) {
      const seen = new Set<string>()
      for (const e of data.commands) {
        if (pathOf(e).length > 1 && !seen.has(pathOf(e).slice(0, -1).join(" "))) problems.push(`${e.command} listed before its group`)
        seen.add(e.command)
      }
    }
  }
  if (data.kind === "errors" || data.kind === "error") {
    const entries = data.kind === "errors" ? data.errors : [data.error]
    // Rule 14: codes once, reserved codes as reserved, reasons once within their code.
    const seen = new Set<string>()
    for (const e of entries) {
      if (seen.has(e.code)) problems.push(`code ${e.code} is registered twice (Annex S2 rule 14)`)
      seen.add(e.code)
      const reserved = RESERVED[e.code] ?? (meta.contractVersion === "1.2" ? RESERVED_IN_12[e.code] : undefined)
      if (reserved && (reserved.exit !== e.exit || reserved.retryable !== e.retryable)) problems.push(`reserved ${e.code} has the wrong exit or retryable`)
      if (declares13(meta)) codeNameProblems(e, problems)
      if (e.reasons) since11(v11, `the reasons of ${e.code}`, problems)
      const reasons = (e.reasons ?? []).map((r) => r.reason)
      for (const r of new Set(reasons.filter((r, i) => reasons.indexOf(r) !== i))) problems.push(`reason ${r} appears twice under ${e.code} (spec 7.6)`)
    }
  }
  if (data.kind === "errors") {
    const codes = new Set(data.errors.map((e) => e.code))
    const needed = new Set(ALWAYS)
    for (const [key, doc] of commandDocs) if (key.startsWith(`${meta.tool} `)) for (const c of doc.errors) needed.add(c)
    for (const c of needed) if (!codes.has(c)) problems.push(`registry lacks ${c}`)
  }
  if (data.kind === "warnings") {
    const codes = data.warnings.map((w) => w.code)
    for (const c of new Set(codes.filter((c, i) => codes.indexOf(c) !== i))) problems.push(`warning ${c} is registered twice (Annex S2 rule 14)`)
  }
}

function checkInput(file: string, value: unknown, problems: string[]) {
  const refusal = rejection(Wire.inputDocument, value)
  if (refusal !== undefined) return void problems.push(`input-document: ${refusal}`)
  const stem = basename(file).replace(/^input-/, "").replace(/\.json$/, "")
  const key = [...commandDocs.keys()].find((k) => stem === k.replace(/ /g, "-") || stem.startsWith(`${k.replace(/ /g, "-")}-`))
  const doc = key ? commandDocs.get(key) : undefined
  if (!doc?.input) return
  const document = value as JsonObject | JsonObject[]
  const items = Array.isArray(document) ? document : [document]
  const complete = !basename(file).includes("fragment")
  if (Array.isArray(document) && !doc.input.batch) problems.push(`${doc.command} takes no batch (spec 10.4)`)
  if (Array.isArray(document) && document.length > (doc.input.maxItems ?? 0)) problems.push("batch over maxItems")
  const fragment = fragmentValidator(doc)
  // A complete document is validated as an invocation: argumentsRef sees its normalised argument object (S1).
  items.forEach((item, i) => {
    const where = Array.isArray(document) ? `/${i}` : ""
    const misfit = rejection(fragment, item)
    if (misfit !== undefined) problems.push(`${where || "/"} fragment: ${misfit}`)
    const args = documentArgs(doc, item, where, problems)
    if (complete) checkArguments(doc, args, where || "/", problems)
  })
}

/** Spec 6.8: `command` splits, as a POSIX shell would, into the tool name followed by `argv`. */
function checkNext(meta: Meta, problems: string[]) {
  for (const n of meta.next ?? []) {
    if (!n.argv.includes("--json")) problems.push(`next ${n.command} drops --json (spec 6.8)`)
    if (n.argv.some((w) => PLACEHOLDER.test(w))) problems.push(`next ${n.command} has a placeholder (spec 6.8)`)
    let words: string[] = []
    try {
      words = shellWords(n.command)
    } catch (e) {
      problems.push(`next ${n.command}: ${(e as Error).message}`)
    }
    if (JSON.stringify(words) !== JSON.stringify([meta.tool, ...n.argv])) problems.push(`next command ${JSON.stringify(n.command)} does not match its argv (spec 6.8)`)
  }
  const cursor = meta.page?.nextCursor
  if (cursor && !(meta.next ?? []).some((n) => n.argv.some((w, i) => (w === "--cursor" && n.argv[i + 1] === cursor) || w === `--cursor=${cursor}`)))
    problems.push("page.nextCursor without a next entry carrying that cursor (spec 6.9)")
}

/** Spec 7.4.2 and 7.6: a code is registered, its exit and retryability are the registry's, its reason too. */
function checkCode(tool: string, error: ErrorBody, at: string, problems: string[]): number | undefined {
  const entry = registered(tool, error.code)
  if (!entry) return void problems.push(`${at}${error.code} is not registered`)
  if (entry.retryable !== error.retryable) problems.push(`${at}${error.code} retryable is ${error.retryable}, the registry says ${entry.retryable}`)
  checkReason(tool, error, at, problems)
  return entry.exit
}

/** Spec 7.6: a reason is registered under its code. */
function checkReason(tool: string, error: { code: string; reason?: string }, at: string, problems: string[]) {
  if (error.reason === undefined) return
  const entry = registered(tool, error.code)
  if (entry && !(entry.reasons ?? []).some((r) => r.reason === error.reason))
    problems.push(`${at}reason ${error.reason} is not registered under ${error.code} (spec 7.6)`)
}

/**
 * The checks every ATIP-owned `meta` gets, whatever the document (spec 6, 7.5, Annex S2 rule 16): `next` and paging,
 * registered warnings, and the field paths of `meta.fields` against the declared minor.
 */
function checkMeta(meta: Meta, v11: boolean, problems: string[]) {
  checkNext(meta, problems)
  // Spec 7.5.1-7.5.2: every warning code is registered. A 1.3 document's codes are in the warning registry; an earlier
  // minor may keep a warning code in the error registry only (7.5.2).
  for (const w of meta.warnings ?? []) {
    if (declares13(meta)) {
      if (!warningRegistered(meta.tool, w.code)) problems.push(`warning ${w.code} is not in the warning registry, which a 1.3 document requires (spec 7.5.2)`)
    } else if (!warningRegistered(meta.tool, w.code) && !registered(meta.tool, w.code)) problems.push(`warning ${w.code} is registered in neither registry (spec 7.5.1)`)
  }
  for (const f of meta.fields ?? []) {
    const problem = fieldPathProblem(f)
    if (problem) problems.push(problem)
    else if (parseFieldPath(f)?.some((s) => s.bracket)) since11(v11, `the bracketed field path ${f}`, problems)
  }
}

/**
 * The checks every ATIP error object gets, at the top of a failure or in a batch item (spec 7.1, 7.4, 7.6, Annex S2
 * rule 16): its code and reason are registered, its `details` too, and a 1.1 document's command hints split.
 * Returns the code's registered exit.
 */
function checkError(meta: Meta, error: ErrorBody, v11: boolean, at: string, problems: string[]): number | undefined {
  const exit = checkCode(meta.tool, error, at, problems)
  if (error.reason !== undefined) since11(v11, `${at}error.reason`, problems)
  for (const [i, d] of (error.details ?? []).entries()) {
    if (!registered(meta.tool, d.code)) problems.push(`${at}details ${i}: ${d.code} is not registered`)
    if (d.reason !== undefined) since11(v11, `${at}details ${i} reason`, problems)
    checkReason(meta.tool, d, `${at}details ${i}: `, problems)
  }
  // Spec 7.1.2: in a 1.1 document, a hint that starts with the tool name is a command line that splits like
  // next[].command. A 1.0 document's prose hint may start with the tool name.
  const hint = error.hint
  if (v11 && hint?.startsWith(`${meta.tool} `)) {
    try {
      shellWords(hint)
    } catch (e) {
      problems.push(`${at}hint ${JSON.stringify(hint)} is not a command line (spec 7.1.2): ${(e as Error).message}`)
    }
  }
  return exit
}

function checkEnvelope(value: unknown, problems: string[], stream?: { output?: Output }) {
  const parsed = Wire.envelope.safeParse(value)
  if (!parsed.success) return void problems.push(`envelope: ${errorsOf(parsed.error)}`)
  const env = value as Envelope
  const meta = env.meta
  const v11 = minorOf(meta, problems)
  checkMeta(meta, v11, problems)
  if (env.error) {
    const exit = checkError(meta, env.error, v11, "", problems)
    if (exit === 2 && env.data !== undefined) problems.push(`refusal ${env.error.code} carries data (spec 6.4)`)
    if (env.error.code === "BATCH_INCOMPLETE" && env.data === undefined) problems.push("BATCH_INCOMPLETE without the batch report (spec 10.11)")
    // Spec 7.4.3: `schema --error` given a code only the warning registry has points at `schema --warning`.
    const asked = env.error.received
    if (meta.command === "schema" && env.error.field === "--error" && typeof asked === "string" && warningRegistered(meta.tool, asked)
      && !registries.get(meta.tool)?.some((e) => e.code === asked)) {
      const want = `${meta.tool} schema --warning ${asked} --json`
      if (env.error.hint !== want) problems.push(`schema --error ${asked}: a warning-only code, so the hint is ${JSON.stringify(want)} (spec 7.4.3)`)
    }
  }
  if (!meta.command && meta.schemaVersion !== "1.0") problems.push(`unresolved command with schemaVersion ${meta.schemaVersion}, not 1.0 (spec 6.11)`)
  const doc = meta.command ? commandDocs.get(`${meta.tool} ${meta.command}`) : undefined
  if (!doc) return
  if (env.error && !doc.errors.includes(env.error.code)) problems.push(`${env.error.code} not in ${doc.command} errors`)
  if (env.data === undefined) {
    // Spec 6.11: the version of the output the invocation would have produced.
    const candidates = [doc.outputs.find((o) => !o.batch), doc.outputs.find((o) => o.batch), stream?.output].flatMap((o) => (o ? [o.schemaVersion] : []))
    if (!candidates.includes(meta.schemaVersion)) problems.push(`schemaVersion ${meta.schemaVersion} is not that of an output this invocation could produce (spec 6.11)`)
    return
  }
  if (doc.outputs.length > 1 && !meta.output) problems.push("meta.output missing (spec 6.6)")
  const output = meta.output ? doc.outputs.find((o) => refName(o.schemaRef) === meta.output) : doc.outputs[0]
  if (!output) return void problems.push(`meta.output ${meta.output} is not an output of ${doc.command}`)
  if (stream?.output && stream.output !== output) problems.push("the end result names another output than the stream's")
  if (meta.schemaVersion !== output.schemaVersion)
    problems.push(`meta.schemaVersion ${meta.schemaVersion} is not ${output.schemaVersion} of ${refName(output.schemaRef)} (spec 6.11)`)
  let schema: z.ZodType = commandSchema(doc, output.schemaRef)
  if (meta.fields) {
    const declared = output.fields
    if (!declared) return void problems.push("meta.fields on an output without fields")
    const selectable = new Set([...declared.paths, ...(declared.keep ?? [])])
    for (const f of meta.fields) {
      if (selectable.has(f) || fieldPathProblem(f)) continue
      if (mapKeyOf(doc, output, f)) since11(v11, `the map key selection ${f}`, problems)
      else problems.push(`field ${f} is not selectable`)
    }
    for (const k of declared.keep ?? []) if (!meta.fields.includes(k)) problems.push(`kept field ${k} missing from meta.fields`)
    const trie = fieldTrie(meta.fields)
    let records: JsonValue = env.data
    for (const segment of decodePointer(declared.records)) records = isObject(records) ? records[segment] : null
    const found: string[] = []
    leaks(records, trie, declared.records, found)
    for (const f of found) problems.push(`unselected member ${f} present (Annex F4)`)
    schema = projectedSchema(doc, output, trie)
  }
  const misfit = rejection(schema, env.data)
  if (misfit !== undefined) problems.push(`data fails ${refName(output.schemaRef)}${meta.fields ? " (projected)" : ""}: ${misfit}`)
  if (output.batch) checkBatch(env, doc, v11, problems)
}

/** Spec 10.11: the generic batch shape, one ordered status per item, nested errors registered, BATCH_INCOMPLETE exactly with a failed item. */
function checkBatch(env: Envelope, doc: CommandDoc, v11: boolean, problems: string[]) {
  // The generic batch report applies whatever the command's own batch schema says.
  const report = rejection(Wire.batchReport, env.data)
  if (report !== undefined) problems.push(`data fails batch-report.schema.json: ${report}`)
  const data = env.data as { items?: BatchItem[] }
  if (!isObject(data) || !Array.isArray(data.items)) return
  const statuses = data.items.map((i) => i.status).join(" ")
  if (!/^((written|unchanged) ?)*(failed( skipped)*)?$/.test(statuses)) problems.push(`batch statuses out of order: ${statuses}`)
  data.items.forEach((item, i) => {
    if (item.index !== i) problems.push(`item ${i} has index ${item.index}`)
    if (item.error) {
      checkError(env.meta, item.error, v11, `item ${i}: `, problems)
      if (!doc.errors.includes(item.error.code)) problems.push(`item ${i}: ${item.error.code} not in ${doc.command} errors`)
    }
  })
  const failed = data.items.findIndex((i) => i.status === "failed")
  if (env.ok && failed >= 0) problems.push("a successful batch with a failed item")
  if (env.error?.code === "BATCH_INCOMPLETE") {
    if (failed < 0) problems.push("BATCH_INCOMPLETE without a failed item (spec 10.11)")
    else if (env.error.field !== `/${failed}`) problems.push(`BATCH_INCOMPLETE field is not /${failed}`)
  } else if (failed >= 0) problems.push("a failed item without BATCH_INCOMPLETE")
}

function checkStream(text: string, problems: string[]) {
  const lines = text.split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l) as StreamLine)
  if (lines.length === 1 && !("type" in lines[0])) {
    // Spec 13.3: a one-line answer without `type` is a refusal before the stream began.
    checkEnvelope(lines[0], problems)
    const env = lines[0] as Envelope
    if (env.ok || (env.error && registered(env.meta.tool, env.error.code)?.exit !== 2)) problems.push("a one-line stream answer that is not a refusal (spec 13.3)")
    return
  }
  lines.forEach((line, i) => {
    const parsed = Wire.streamLine.safeParse(line)
    if (parsed.success) return
    // Report the errors of the branch `type` selects, then of the end line's envelope.
    const l: StreamLine = line
    const branch = l.type === "start" ? Wire.streamStart : l.type === "event" ? Wire.streamEvent : l.type === "end" ? Wire.streamEnd : undefined
    const end = l.type === "end" && l.result !== undefined ? rejection(Wire.envelope, l.result) : undefined
    const inBranch = branch && rejection(branch, l)
    if (end !== undefined) problems.push(`line ${i + 1}: end result is not an envelope: ${end}`)
    else problems.push(`line ${i + 1}: ${inBranch ? inBranch : errorsOf(parsed.error)}`)
  })
  const [first, last] = [lines[0], lines.at(-1)]
  if (first?.type !== "start") problems.push("first line is not start")
  if (last?.type !== "end") problems.push("last line is not end: the stream was cut off (spec 13.2)")
  lines.slice(1, -1).forEach((l, i) => l.type !== "event" && problems.push(`line ${i + 2} is ${l.type}, not event`))
  if (first?.type !== "start") return
  // Spec 15.5 and Annex S2 rule 16: the start line declares the stream's minor, as an envelope does.
  minorOf(first, problems)
  // Spec 13.1: the start line names the stream output when there are several; events are decoded by it at once.
  const doc = commandDocs.get(`${first.tool} ${first.command}`)
  const streams = doc?.outputs.filter((o) => o.kind === "stream") ?? []
  if (doc && doc.outputs.length > 1 && !first.output) problems.push("start line without output, but the command declares several outputs (spec 13.1)")
  const output = first.output ? streams.find((o) => refName(o.schemaRef) === first.output) : streams.length === 1 ? streams[0] : undefined
  if (doc && !output) problems.push(`start output ${first.output ?? "(none)"} is not a stream output of ${first.command}`)
  if (output && first.schemaVersion !== output.schemaVersion) problems.push(`start schemaVersion ${first.schemaVersion} is not ${output.schemaVersion}`)
  if (doc && output?.eventRef) {
    const events = commandSchema(doc, output.eventRef)
    lines.slice(1).forEach((l, i) => {
      const misfit = l.type === "event" ? rejection(events, l.data) : undefined
      if (misfit !== undefined) problems.push(`event ${i + 1} fails ${refName(output.eventRef ?? "")}: ${misfit}`)
    })
  }
  if (last?.type !== "end" || !last.result) return
  const result = last.result
  if (result.meta?.command !== first.command || result.meta?.tool !== first.tool) problems.push("end result is for another command or tool (spec 13.1)")
  if (result.meta?.contractVersion !== first.contractVersion) problems.push("the end result declares another contract version than the start line (spec 15.5)")
  if (first.output && result.meta?.output !== first.output) problems.push(`end meta.output ${result.meta?.output ?? "(none)"} is not the start line's ${first.output}`)
  checkEnvelope(result, problems, { output })
}

// ---- the caller (spec 15.4, 15.6) ----
/** The values of a listed set, read from the contract schemas themselves so that they cannot drift. */
const schemaFile = (name: string) => JSON.parse(readFileSync(join(repo, "schema", name), "utf8")) as JsonObject & { $defs: Record<string, JsonObject> }
const docDefs = schemaFile("schema-doc.schema.json").$defs
const prop = (def: JsonObject | undefined, name: string): JsonValue | undefined => (isObject(def?.properties) ? def.properties[name] : undefined)
const listed = (node: JsonValue | undefined): JsonValue[] => (isObject(node) && Array.isArray(node.enum) ? node.enum : isObject(node) && node.const !== undefined ? [node.const] : [])
const KNOWN = {
  kinds: ["tree", "group", "command", "schemas", "errors", "error", "warnings", "warning"],
  effects: listed(docDefs.effect),
  idempotency: listed(docDefs.idempotency),
  levels: listed(prop(docDefs.tree, "level")),
  entryKinds: listed(prop(docDefs.treeEntry, "kind")),
  operandTypes: listed(prop(docDefs.operand, "valueType")),
  optionTypes: listed(prop(docDefs.option, "valueType")),
  rules: listed(prop(docDefs.constraint, "rule")),
  inputOptions: listed(prop(docDefs.input, "option")),
  domainKeywords: Object.keys(isObject(docDefs.domainNode.properties) ? docDefs.domainNode.properties : {}),
  jsonTypes: listed(docDefs.jsonType),
  outputKinds: listed(prop(docDefs.output, "kind")),
  statuses: listed(prop(schemaFile("batch-report.schema.json").$defs.item, "status")),
  lineTypes: ["start", "event", "end"],
}

/**
 * Every string-valued `enum` or `const` in the contract schemas that a document's member takes (not one inside a
 * condition, a `not` or `propertyNames`), as `file#pointer`. Each must have a row in the table of spec 15.4 and a
 * treatment in the caller's view below; `checkCallerCoverage` fails when a schema gains one that is not covered.
 */
const CALLER_COVERED: Record<string, string> = {
  "envelope.schema.json#/$defs/meta/properties/contract": "meta.contract: another major, refused",
  "stream-line.schema.json#/$defs/start/properties/contract": "meta.contract: another major, refused",
  "schema-doc.schema.json#/allOf/1/properties/meta/properties/command": "a schema answer's meta.command: identity of the answer, not a listed set",
  "schema-doc.schema.json#/$defs/effect": "effect: destructive",
  "schema-doc.schema.json#/$defs/idempotency": "idempotency: once",
  "schema-doc.schema.json#/$defs/treeEntry/properties/kind": "tree entry kind: left out",
  "schema-doc.schema.json#/$defs/tree/properties/kind": "data.kind: unusable",
  "schema-doc.schema.json#/$defs/tree/properties/level": "level: L1",
  "schema-doc.schema.json#/$defs/group/properties/kind": "data.kind: unusable",
  "schema-doc.schema.json#/$defs/errors/properties/kind": "data.kind: unusable",
  "schema-doc.schema.json#/$defs/error/properties/kind": "data.kind: unusable",
  "schema-doc.schema.json#/$defs/warnings/properties/kind": "data.kind: unusable",
  "schema-doc.schema.json#/$defs/warning/properties/kind": "data.kind: unusable",
  "schema-doc.schema.json#/$defs/command/properties/kind": "data.kind: unusable",
  "schema-doc.schema.json#/$defs/schemas/properties/kind": "data.kind: unusable",
  "schema-doc.schema.json#/$defs/operand/properties/valueType": "valueType: argument left out",
  "schema-doc.schema.json#/$defs/option/properties/valueType": "valueType: argument left out",
  "schema-doc.schema.json#/$defs/jsonType": "domain type: domain left out",
  "schema-doc.schema.json#/$defs/constraint/properties/rule": "rule: constraint left out",
  "schema-doc.schema.json#/$defs/output/properties/kind": "output kind: left out",
  "schema-doc.schema.json#/$defs/input/properties/option": "input.option: input left out",
  "batch-report.schema.json#/$defs/item/properties/status": "status: item left out",
  "stream-line.schema.json#/$defs/start/properties/type": "line type: left out",
  "stream-line.schema.json#/$defs/event/properties/type": "line type: left out",
  "stream-line.schema.json#/$defs/end/properties/type": "line type: left out",
}
function checkCallerCoverage(): string[] {
  const found: string[] = []
  const SKIP = new Set(["if", "then", "else", "not", "propertyNames", "contains"])
  const walk = (node: JsonValue, pointer: string, file: string) => {
    if (Array.isArray(node)) return node.forEach((n, i) => walk(n, `${pointer}/${i}`, file))
    if (!isObject(node)) return
    const values = Array.isArray(node.enum) ? node.enum : node.const !== undefined ? [node.const] : []
    if (values.some((v) => typeof v === "string") && !pointer.includes("/domainNode/")) found.push(`${file}#${pointer}`)
    for (const [k, v] of Object.entries(node)) if (!SKIP.has(k) && k !== "examples" && k !== "default") walk(v, `${pointer}/${k}`, file)
  }
  for (const f of readdirSync(join(repo, "schema")).filter((f) => f.endsWith(".json"))) walk(JSON.parse(readFileSync(join(repo, "schema", f), "utf8")) as JsonValue, "", f)
  return found.filter((f) => !CALLER_COVERED[f]).map((f) => `${f} lists string values, but the caller table of spec 15.4 has no row for it`)
}

/**
 * One row of the table of spec 15.4, applied to one member: a known string is kept; an unknown string returns false
 * so that the caller applies the row's treatment; a non-string, or a missing required member, is a wrong shape and
 * is reported in `problems`.
 */
function knownValue(value: JsonValue | undefined, set: JsonValue[], at: string, problems: string[], required = false): boolean {
  if (value === undefined) {
    if (required) problems.push(`${at} is missing (spec 15.4: a required listed member)`)
    return true
  }
  if (typeof value !== "string") {
    problems.push(`${at} is ${JSON.stringify(value)}, not a string (spec 15.4: a known member of the wrong type)`)
    return true
  }
  return set.includes(value)
}

/** Whether a domain uses only known keywords and known JSON type names, recursively (spec 15.4, `domain` row). */
function domainKnown(node: JsonValue, at: string, problems: string[]): boolean {
  if (!isObject(node)) return true
  for (const [k, v] of Object.entries(node)) {
    if (!KNOWN.domainKeywords.includes(k)) return false
    if (k === "type" && ![v].flat().every((t) => knownValue(t, KNOWN.jsonTypes, `${at} type`, problems))) return false
    if (k === "properties" && isObject(v) && !Object.entries(v).every(([n, c]) => domainKnown(c, `${at}/properties/${n}`, problems))) return false
    if ((k === "items" || k === "additionalProperties") && !domainKnown(v, `${at}/${k}`, problems)) return false
  }
  return true
}

/**
 * A caller's view of a `schema` answer: every unknown string handled as the table of spec 15.4 says. `notes` says
 * what was done; `problems` gets every wrong shape.
 */
function schemaAnswerView(answer: JsonValue, notes: string[], problems: string[]): JsonValue {
  const view = structuredClone(answer)
  if (!isObject(view) || !isObject(view.data)) return view
  const data = view.data
  if (!knownValue(data.kind, KNOWN.kinds, "data.kind", problems, true)) {
    notes.push(`data.kind ${String(data.kind)} is unknown: data unusable`)
    view.data = {}
    return view
  }
  const effect = (node: JsonObject, at: string) => {
    if (knownValue(node.effect, KNOWN.effects, `${at} effect`, problems)) return false
    notes.push(`${at} effect ${String(node.effect)} is unknown: treated as destructive`)
    node.effect = "destructive"
    return true
  }
  if (data.kind === "tree" && !knownValue(data.level, KNOWN.levels, "tree level", problems)) {
    notes.push(`level ${String(data.level)} is unknown: treated as L1`)
    data.level = "L1"
  }
  if (Array.isArray(data.commands))
    data.commands = data.commands.filter((e) => {
      if (!isObject(e)) return true
      if (!knownValue(e.kind, KNOWN.entryKinds, `tree entry ${String(e.command)} kind`, problems)) {
        notes.push(`tree entry ${String(e.command)} of unknown kind left out`)
        return false
      }
      effect(e, `tree entry ${String(e.command)}`)
      return true
    })
  if (data.kind !== "command") return view
  const destructive = effect(data, "the command")
  if (!knownValue(data.idempotency, KNOWN.idempotency, "idempotency", problems) || (destructive && data.idempotency === undefined)) {
    notes.push(`idempotency ${String(data.idempotency ?? "(none)")} read as once`)
    data.idempotency = "once"
  }
  for (const [key, types] of [["operands", KNOWN.operandTypes], ["options", KNOWN.optionTypes]] as const) {
    const list = data[key]
    if (!Array.isArray(list)) continue
    data[key] = list.filter((a) => {
      if (!isObject(a)) return true
      if (!knownValue(a.valueType, types, `argument ${String(a.name)} valueType`, problems)) {
        notes.push(`argument ${String(a.name)} of unknown valueType ${String(a.valueType)} is unusable${a.required === true ? ", so the command is unusable" : ""}`)
        return false
      }
      if (a.domain !== undefined && !domainKnown(a.domain, `argument ${String(a.name)} domain`, problems)) {
        notes.push(`the domain of ${String(a.name)} has an unknown keyword or type: left out of the caller's checks`)
        delete a.domain
      }
      return true
    })
  }
  if (Array.isArray(data.constraints))
    data.constraints = data.constraints.filter((c) => {
      if (!isObject(c) || knownValue(c.rule, KNOWN.rules, "constraint rule", problems, true)) return true
      notes.push(`constraint rule ${String(c.rule)} is unknown: left out of the caller's checks, the tool still enforces it`)
      return false
    })
  if (isObject(data.input) && !knownValue(data.input.option, KNOWN.inputOptions, "input.option", problems)) {
    notes.push(`input.option ${String(data.input.option)} is unknown: input left out, argv only`)
    delete data.input
    if (Array.isArray(data.options)) data.options = data.options.filter((o) => !(isObject(o) && o.name === "input"))
  }
  if (Array.isArray(data.outputs))
    data.outputs = data.outputs.filter((o) => {
      if (!isObject(o) || knownValue(o.kind, KNOWN.outputKinds, `output ${String(o.schemaRef)} kind`, problems)) return true
      notes.push(`output ${String(o.schemaRef)} of unknown kind ${String(o.kind)} left out`)
      return false
    })
  return view
}

/** A caller's view of a batch report: items of an unknown `status` are left out (spec 15.4, batch-report row). */
function batchView(envelope: JsonValue, notes: string[], problems: string[]): JsonValue {
  const view = structuredClone(envelope)
  if (!isObject(view) || !isObject(view.data) || !Array.isArray(view.data.items)) return view
  view.data.items = view.data.items.filter((item) => {
    if (!isObject(item) || knownValue(item.status, KNOWN.statuses, `item ${String(item.index)} status`, problems, true)) return true
    notes.push(`item ${String(item.index)} of unknown status ${String(item.status)}: outcome unknown, left out`)
    return false
  })
  return view
}

/**
 * Spec 15.4 and 15.6: a document of a later minor (or one with members this repository does not know) that a caller
 * of this minor must read. Its view (every unknown string handled as the table of 15.4 says) passes the contract
 * schemas read open, and the document itself fails them closed, so that it really exercises what a caller must
 * ignore. A document whose `meta.contract` names another major stays rejected.
 *   caller-schema-*  a `schema` answer       caller-batch-*  a batch report (its data against batch-report)
 *   caller-stream-*  an NDJSON stream        anything else: an envelope
 */
function checkCallerDocument(name: string, text: string, problems: string[]) {
  const notes: string[] = []
  if (name.endsWith(".ndjson")) {
    const lines = text.split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l) as JsonValue)
    const kept = lines.filter((l, i) => !isObject(l) || knownValue(l.type, KNOWN.lineTypes, `line ${i + 1} type`, problems, true) || void notes.push(`line ${i + 1} of unknown type left out`))
    const open = contractShape(CallerWire, "stream-line.schema.json")
    kept.forEach((l, i) => {
      const misfit = rejection(open, l)
      if (misfit !== undefined) problems.push(`a caller reading stream-line.schema.json open rejects kept line ${i + 1}: ${misfit}`)
    })
    if (!isObject(kept[0]) || kept[0].type !== "start" || !isObject(kept.at(-1)) || (kept.at(-1) as JsonObject).type !== "end") problems.push("the kept lines do not run from start to end")
    if (lines.every((l) => Wire.streamLine.safeParse(l).success)) problems.push("every line passes stream-line.schema.json closed, so it carries nothing a caller must ignore")
    return
  }
  const value = JSON.parse(text) as JsonValue
  const schemaAnswer = name.startsWith("caller-schema-")
  const file = schemaAnswer ? "schema-doc.schema.json" : "envelope.schema.json"
  const view = schemaAnswer ? schemaAnswerView(value, notes, problems) : name.startsWith("caller-batch-") ? batchView(value, notes, problems) : value
  const unusable = notes.some((n) => n.endsWith("data unusable"))
  const open = contractShape(CallerWire, unusable ? "envelope.schema.json" : file)
  const openError = rejection(open, view)
  if (openError !== undefined) {
    // Report the errors of the branch `data.kind` selects, as checkSchemaAnswer does.
    const data = isObject(view) ? view.data : undefined
    const kind = isObject(data) && typeof data.kind === "string" && KNOWN.kinds.includes(data.kind) ? data.kind : undefined
    const branch = schemaAnswer && !unusable && kind ? CallerWire.documents[kind as keyof typeof CallerWire.documents] : undefined
    const inBranch = branch && rejection(branch, data)
    problems.push(`a caller reading ${file} open rejects it: ${inBranch ? `/data: ${inBranch}` : openError}`)
  }
  if (name.startsWith("caller-batch-")) {
    const data = isObject(view) ? view.data : undefined
    const batch = rejection(CallerWire.batchReport, data)
    if (batch !== undefined) problems.push(`a caller reading batch-report.schema.json open rejects its data: ${batch}`)
    if (Wire.batchReport.safeParse(isObject(value) ? value.data : undefined).success && contractShape(Wire, file).safeParse(value).success)
      problems.push("it passes the schemas closed, so it carries nothing a caller must ignore")
    return
  }
  if (contractShape(Wire, file).safeParse(value).success) problems.push(`it passes ${file} closed, so it carries nothing a caller must ignore`)
}

/**
 * Spec 15.5: a tool whose build declares 1.1 or later sets `contract` and `contractVersion` on every envelope (a stream's end
 * result included) and on every stream start line, so that an unmarked document is always a 1.0 document. Checked
 * last, so that a document's own first problem is reported first.
 */
function checkMarkers(name: string, text: string, problems: string[]) {
  const marked = (o: { contract?: string; contractVersion?: string } | undefined, what: string, tool?: string) => {
    const minor = (tool && toolMinors.get(tool)) ?? "1.0"
    if (minor === "1.0") return
    if (!o?.contract || !o.contractVersion)
      problems.push(`${tool} declares ${minor}, but ${what} lacks contract or contractVersion (spec 15.5)`)
  }
  if (name.endsWith(".ndjson")) {
    const lines = text.split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l) as StreamLine & { meta?: Meta })
    for (const [i, l] of lines.entries()) {
      if (l.type === "start") marked(l as { contract?: string; contractVersion?: string }, `start line ${i + 1}`, l.tool)
      else if (l.type === "end" && l.result?.meta) marked(l.result.meta, `the end result`, l.result.meta.tool)
      else if (l.type === undefined && l.meta) marked(l.meta, "the refusal", l.meta.tool)
    }
    return
  }
  const doc = JSON.parse(text) as { meta?: Meta }
  if (doc.meta) marked(doc.meta, "the document", doc.meta.tool)
}

/**
 * Spec 5.1: every JSON document of a 1.4 tool is compact. The example file is exactly `JSON.stringify(JSON.parse(line))`
 * for each document (one per line in a stream), member order kept, each followed by one newline. A document that declares
 * 1.4 or later is held to it; earlier ones are not (the schema answers of canon, ledger and tally stay as they were).
 */
function compactProblems(name: string, text: string, problems: string[]) {
  const documents = name.endsWith(".ndjson") ? text.split("\n").filter((l) => l !== "") : [text.replace(/\n$/, "")]
  const first = JSON.parse(documents[0]) as { contractVersion?: string; meta?: Meta }
  const minor = first.contractVersion ?? first.meta?.contractVersion ?? "1.0"
  if (MINORS.indexOf(minor) < MINORS.indexOf("1.4")) return
  // Spec 5.1 forbids whitespace outside strings and nothing else: number spellings and escapes stay as written.
  if (!text.endsWith("\n") || text.startsWith("\n") || text.includes("\n\n"))
    problems.push("the file is not compact JSON: each document is followed by exactly one newline, and nothing precedes the first (spec 5.1)")
  for (const [i, document] of documents.entries())
    if (whitespaceOutsideStrings(document)) {
      problems.push(`the file is not compact JSON: ${documents.length > 1 ? `document ${i + 1} has ` : ""}whitespace outside a string, which a document that declares 1.4 must not have (spec 5.1)`)
      return
    }
}

/** Whether a space, tab, CR or LF occurs outside a JSON string. */
function whitespaceOutsideStrings(document: string): boolean {
  let inString = false
  for (let i = 0; i < document.length; i++) {
    const c = document[i]
    if (inString) {
      if (c === "\\") i++
      else if (c === '"') inString = false
    } else if (c === '"') inString = true
    else if (c === " " || c === "\t" || c === "\r" || c === "\n") return true
  }
  return false
}

function check(path: string): string[] {
  const problems: string[] = []
  const name = basename(path)
  try {
    if (name.startsWith("caller-")) checkCallerDocument(name, readFileSync(path, "utf8"), problems)
    else if (name.endsWith(".ndjson")) checkStream(readFileSync(path, "utf8"), problems)
    else if (name.startsWith("schema-")) checkSchemaAnswer(readJson(path), problems)
    else if (name.startsWith("input-")) checkInput(path, readJson(path), problems)
    else checkEnvelope(readJson(path), problems)
    if (!name.startsWith("caller-") && !name.startsWith("input-")) checkMarkers(name, readFileSync(path, "utf8"), problems)
    if (!name.startsWith("caller-") && !name.startsWith("input-")) compactProblems(name, readFileSync(path, "utf8"), problems)
  } catch (e) {
    problems.push(`not parseable: ${(e as Error).message}`)
  }
  return problems
}

/**
 * Every section number the spec's prose refers to exists as a heading or a numbered paragraph. The spec carries no
 * decisions (decisions/), so the whole document, Appendix A (Prior art) included, is checked.
 */
function checkSpecReferences(): string[] {
  const spec = readFileSync(join(repo, "spec", "atip-1.md"), "utf8")
  const labels = specLabels()
  const prose = spec
    .replace(/```[\s\S]*?```/g, "") // code blocks
    .replace(/`[^`\n]*`/g, "") // code spans (versions, values)
    .replace(/\[[^\]\n]*\]/g, "") // evidence citations name sections of other files
    .replace(/RFC \d+ §\d+/g, "") // RFC sections
    // Section 1 has no third level, so `1.x.y` is a contract version (`1.1.2`), never a reference.
    .replace(/(?<![\w.])1\.\d+\.\d+(?![\w]|\.\d)/g, "")
  const missing = new Set<string>()
  // No section is numbered `N.0`, so `1.0` is the contract's version, not a reference; section 1 stops at 1.4, so a
  // later minor this repository describes (`1.5`) is a version too.
  for (const m of prose.matchAll(/(?<![\w.])([1-9]\d?\.\d{1,2}(?:\.\d{1,2})?)(?![\w]|\.\d)/g))
    if (!m[1].endsWith(".0") && !labels.has(m[1]) && !MINORS.includes(m[1])) missing.add(m[1])
  return [...missing].map((r) => `spec refers to section ${r}, which does not exist`)
}

/** The section labels of the spec: headings and numbered paragraphs. */
function specLabels(): Set<string> {
  const spec = readFileSync(join(repo, "spec", "atip-1.md"), "utf8")
  return new Set(spec.split("\n").flatMap((line) => line.match(/^(?:#+ |\*\*)?(\d+(?:\.\d+)*)\.? /)?.slice(1, 2) ?? []))
}

/**
 * The annexes' sections (`F1`, `V2`, `S2`) and, for each section, the numbers of its top-level numbered list items
 * (the rules of S2, the items of S1).
 */
function annexLabels(): Map<string, Set<number>> {
  const labels = new Map<string, Set<number>>()
  for (const f of readdirSync(join(repo, "spec")).filter((f) => /^annex-.*\.md$/.test(f))) {
    let section: Set<number> | undefined
    for (const line of readFileSync(join(repo, "spec", f), "utf8").split("\n")) {
      const heading = /^## ([A-Z]\d+)\. /.exec(line)
      if (heading) labels.set(heading[1], (section = new Set()))
      const item = /^(\d+)\. /.exec(line)
      if (item && section) section.add(Number(item[1]))
    }
  }
  return labels
}

/**
 * Every `spec <N.N>` reference in the annexes and the repository documents, and every `Annex <X><n>` reference
 * (with its `rule <n>` or `item <n>`) there and in the spec, names something that exists. The CHANGELOG is left out:
 * its entries cite the sections of their own release.
 */
function checkDocumentReferences(): string[] {
  const spec = specLabels()
  const annex = annexLabels()
  const files = [
    ...readdirSync(join(repo, "spec")).filter((f) => f.endsWith(".md")).map((f) => join("spec", f)),
    ...readdirSync(join(repo, "approaches")).filter((f) => f.endsWith(".md")).map((f) => join("approaches", f)),
    "README.md",
    join("examples", "README.md"),
  ]
  const problems: string[] = []
  for (const file of files) {
    const text = readFileSync(join(repo, file), "utf8")
    if (file !== join("spec", "atip-1.md"))
      for (const m of text.matchAll(/\bspec (\d+\.\d+(?:\.\d+)?)(?![\w]|\.\d)/g))
        if (!spec.has(m[1])) problems.push(`${file} refers to spec ${m[1]}, which does not exist`)
    for (const m of text.matchAll(/\bAnnex ([A-Z]\d+)(?: (?:rules?|items?) (\d+)(?:(?:-| and |, )(\d+))*)?/g)) {
      const section = annex.get(m[1])
      if (!section) problems.push(`${file} refers to Annex ${m[1]}, which does not exist`)
      else
        for (const n of [m[2], m[3]].filter(Boolean))
          if (!section.has(Number(n))) problems.push(`${file} refers to Annex ${m[1]} ${n}, which does not exist`)
    }
  }
  return problems
}

let failed = 0
let passed = 0
for (const [dir, mustPass] of [[exampleDir, true], [join(exampleDir, "invalid"), false]] as const) {
  for (const f of readdirSync(dir).filter((f) => /\.(nd)?json$/.test(f)).sort()) {
    const problems = check(join(dir, f))
    const rel = join(dir, f).slice(repo.length + 1)
    const ok = mustPass === (problems.length === 0)
    ok ? passed++ : failed++
    if (mustPass) console.log(`${ok ? "ok  " : "FAIL"}  ${rel}${problems.map((p) => `\n      ${p}`).join("")}`)
    else console.log(`${ok ? "ok  " : "FAIL"}  ${rel.padEnd(70)} ${ok ? `rejected: ${problems[0]}` : "accepted, but it must be rejected"}`)
  }
}
const references = checkSpecReferences()
references.length ? failed++ : passed++
console.log(`${references.length ? "FAIL" : "ok  "}  spec/atip-1.md cross-references${references.map((p) => `\n      ${p}`).join("")}`)
const documentReferences = checkDocumentReferences()
documentReferences.length ? failed++ : passed++
console.log(
  `${documentReferences.length ? "FAIL" : "ok  "}  references in the annexes and documents (spec sections, annex items)${documentReferences.map((p) => `\n      ${p}`).join("")}`,
)
const coverage = checkCallerCoverage()
coverage.length ? failed++ : passed++
console.log(`${coverage.length ? "FAIL" : "ok  "}  every listed string member has a caller treatment (spec 15.4)${coverage.map((p) => `\n      ${p}`).join("")}`)
const regex = checkRegexCases()
regex.length ? failed++ : passed++
console.log(`${regex.length ? "FAIL" : "ok  "}  scripts/regex-cases.json (${regexCases.length} cases, ECMAScript side and form)${regex.map((p) => `\n      ${p}`).join("")}`)
console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
