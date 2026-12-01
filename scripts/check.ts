// Validates every example in examples/ against the atip/2 JSON Schemas in schema/ and against the rules JSON Schema
// cannot express (the core rules, the bindings' tables and the derived surfaces). Run through scripts/validate.sh. A
// non-normative tool that tests documents against the spec; it is not the definition of conformance.
//
//   examples/core/*          the documents of the core: `schema` answers (the reference catalog of the tool `acme`),
//                              envelopes, streams and input documents
//   examples/cli|http|mcp/*  recorded exchanges of one binding, in the form examples/README.md defines
//   <dir>/invalid/*            must be rejected, each by one broken rule (the first problem found is printed)
//
// Which checks apply follows the file name in core/: `schema-<kind>-<tool>[.<operation>]…` a `schema` answer,
// `input-<tool>.<operation>.…` an input document, `stream-*.ndjson` a stream, anything else an envelope.
//
// Every document is read through zod, as `z.fromJSONSchema` reads the schemas of schema/ with their cross-file `$ref`s
// bundled (`rewrite` first puts each schema into a form zod reads as the draft does), then through the semantic
// rules. The schemas stay in the zod-readable subset (no if/then/else, unevaluated*, dependent*).
import { z } from "../packages/atip/node_modules/zod/index.js"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"

type J = string | number | boolean | null | J[] | { [key: string]: J }
type JO = { [key: string]: J }
type SchemaNode = JO | boolean

const repo = process.argv[2]
const isObject = (v: unknown): v is JO => typeof v === "object" && v !== null && !Array.isArray(v)
const isStr = (v: unknown): v is string => typeof v === "string"
const same = (a: unknown, b: unknown): boolean => canonical(a) === canonical(b)
/** JSON with the members of every object in key order: equality of documents is independent of member order. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`
  if (isObject(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`
  return JSON.stringify(v)
}
const clone = <T>(v: T): T => structuredClone(v)
/** `o` without the members `keys` name. */
const omit = (o: JO, keys: string[]): JO => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)))
const readJson = (path: string): J => JSON.parse(readFileSync(path, "utf8")) as J

// ---- the contract schemas, bundled and read with zod ----
const SCHEMA_DIR = join(repo, "schema")
const ID_BASE = "https://atip.dev/2/"
const FORBIDDEN = ["if", "then", "else", "unevaluatedProperties", "unevaluatedItems", "dependentRequired", "dependentSchemas", "dependencies"]

/** Calls `visit` on every schema position of a schema (a keyword's value that is a schema), not on a property that merely has a keyword's name. */
function walkSchemas(node: J | undefined, visit: (schema: JO, path: string) => void, path = "#"): void {
  if (!isObject(node)) return
  visit(node, path)
  for (const key of ["items", "additionalProperties", "contains", "propertyNames", "not", "if", "then", "else", "unevaluatedProperties", "unevaluatedItems", "contentSchema"])
    walkSchemas(node[key], visit, `${path}/${key}`)
  for (const key of ["allOf", "anyOf", "oneOf", "prefixItems"]) {
    const list = node[key]
    if (Array.isArray(list)) list.forEach((child, i) => walkSchemas(child, visit, `${path}/${key}/${i}`))
  }
  for (const key of ["properties", "patternProperties", "$defs", "dependentSchemas"]) {
    const map = node[key]
    if (isObject(map)) for (const [name, child] of Object.entries(map)) walkSchemas(child, visit, `${path}/${key}/${name}`)
  }
}

const loaded = new Map<string, { stem: string; doc: JO }>()
const contractProblems: string[] = []
for (const file of readdirSync(SCHEMA_DIR).filter((f) => f.endsWith(".schema.json")).sort()) {
  const doc = readJson(join(SCHEMA_DIR, file)) as JO
  const stem = file.replace(/\.schema\.json$/, "")
  if (doc.$id !== `${ID_BASE}${file}`) contractProblems.push(`${file}: $id is ${String(doc.$id)}, expected ${ID_BASE}${file}`)
  if (doc.$schema !== "https://json-schema.org/draft/2020-12/schema") contractProblems.push(`${file}: $schema is not draft 2020-12`)
  loaded.set(file, { stem, doc })
}
const REF = /^(?:https:\/\/atip\.dev\/2\/([a-z0-9-]+)\.schema\.json)?(?:#\/\$defs\/([A-Za-z0-9]+))?$/

/** The bundle: every schema file and every `$defs` entry of it as one `$defs` entry; a ref becomes `#/$defs/<file>` or `#/$defs/<file>__<def>`. */
function bundle(): Record<string, JO> {
  const defs: Record<string, JO> = {}
  for (const { stem, doc } of loaded.values()) {
    const root = omit(doc, ["$schema", "$id", "$defs", "title", "description"])
    const $defs = doc.$defs
    const fix = (schema: JO) => {
      const copy = clone(schema)
      walkSchemas(copy, (node, path) => {
        if (node.$ref === undefined) return
        const ref = String(node.$ref)
        const m = REF.exec(ref)
        if (!m || (m[1] === undefined && m[2] === undefined)) return void contractProblems.push(`${stem} ${path}: $ref ${ref} is neither a local $defs ref nor a full $id URL`)
        const file = m[1] ?? stem
        if (!loaded.has(`${file}.schema.json`)) return void contractProblems.push(`${stem} ${path}: $ref ${ref} names no schema of schema/`)
        node.$ref = `#/$defs/${file}${m[2] !== undefined ? `__${m[2]}` : ""}`
      })
      return copy
    }
    defs[stem] = fix(root)
    if (isObject($defs)) for (const [name, def] of Object.entries($defs)) defs[`${stem}__${name}`] = fix(def as JO)
  }
  return defs
}

for (const { stem, doc } of loaded.values())
  walkSchemas(doc, (node, path) => {
    for (const key of FORBIDDEN) if (key in node) contractProblems.push(`${stem} ${path}: ${key} is outside the subset zod reads`)
  })
const bundled = bundle()

const ANNOTATIONS = ["title", "description", "default", "examples", "deprecated", "readOnly", "writeOnly", "$comment"]
const JSON_TYPES = ["null", "boolean", "object", "array", "number", "string"]
const LIMITS = ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf", "minLength", "maxLength", "minItems", "maxItems", "minProperties", "maxProperties"]
const TYPED_KEYWORDS = [
  "properties", "required", "additionalProperties", "patternProperties", "propertyNames", "minProperties", "maxProperties",
  "items", "prefixItems", "minItems", "maxItems", "uniqueItems", "contains", "minContains", "maxContains",
  "minLength", "maxLength", "pattern", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf",
]

/** `value` as a schema that only it satisfies: zod reads `const` and `enum` by identity, which no object or array has. */
const only = (value: J): SchemaNode =>
  Array.isArray(value)
    ? { type: "array", minItems: value.length, prefixItems: value.map(only), items: false }
    : isObject(value)
      ? { type: "object", required: Object.keys(value), properties: Object.fromEntries(Object.entries(value).map(([k, v]) => [k, only(v)])), additionalProperties: false }
      : { const: value }

/**
 * The schema as zod reads it as the draft does. The gaps of `z.fromJSONSchema` that the rewrites close:
 *  - `$ref` with sibling keywords, an `anyOf`, `oneOf` or `allOf` beside another one, and `enum` or `const` beside `type`, `properties`, …:
 *    zod keeps one of them and drops the rest. Each keyword becomes a member of one conjunction.
 *  - `not`: zod refuses all but `{}`. `not S` is `oneOf [S, true]`: exactly one matches, and `true` always does, so S must not.
 *  - `enum` and `const` of an object or array: zod compares by identity. `only` spells the value as a schema.
 *  - `properties`, `items`, `required`, `pattern`, … without a `type`: zod reads the schema as `any`, and the draft applies each keyword to the
 *    instances of its own type. The schema gets every JSON type, so each keyword meets its own instances.
 *  - `required` names that `properties` lacks: zod ignores them. They become properties that accept anything.
 *  - `minItems` and `maxItems` without `items` or `prefixItems`: zod drops them. `items: true` makes it read them.
 *  - `format`: an annotation here, but zod asserts the formats it knows. It is left out.
 *  - `allOf`: zod's z.intersection merges the members' results, and then a key that a closed member refuses is no error when another
 *    member knows it. The draft judges the keys of each member by that member alone, so the members are joined as
 *    `oneOf [anyOf [not A, not B], true]`.
 *  - a keyword whose value is of the wrong kind (`maximum: null`): zod reads the schema as if the keyword were absent; the draft's
 *    meta-schema refuses it, so does `rewrite`.
 * Refs are already `#/$defs/<name>` (`bundle`) and stay as they are.
 */
function rewrite(node: SchemaNode): SchemaNode {
  if (typeof node === "boolean") return node
  if (!isObject(node)) throw new Error("a schema is an object or a boolean")
  const sub = (child: J) => rewrite(child as SchemaNode)
  const parts: SchemaNode[] = []
  const own: JO = {}
  for (const [key, value] of Object.entries(node)) {
    if (ANNOTATIONS.includes(key) || key === "format" || key === "$schema" || key === "$id") continue
    if (LIMITS.includes(key) ? !(typeof value === "number" && Number.isFinite(value)) : key === "pattern" ? typeof value !== "string" : key === "required" && !(Array.isArray(value) && value.every(isStr)))
      throw new Error(`${key} is not of the kind the draft allows`)
    if (key === "$ref") parts.push({ $ref: value })
    else if (key === "anyOf" || key === "oneOf") parts.push({ [key]: (value as J[]).map(sub) })
    else if (key === "allOf") parts.push(...(value as J[]).map(sub))
    else if (key === "not") parts.push({ oneOf: [sub(value), true] })
    else if (key === "const") parts.push(only(value))
    else if (key === "enum") parts.push((value as J[]).every((v) => v === null || typeof v !== "object") ? { enum: value } : { anyOf: (value as J[]).map(only) })
    else if (key === "properties" || key === "patternProperties") own[key] = Object.fromEntries(Object.entries(value as JO).map(([name, child]) => [name, sub(child)]))
    else if (key === "items" || key === "additionalProperties" || key === "contains" || key === "propertyNames") own[key] = sub(value)
    else if (key === "prefixItems") own[key] = (value as J[]).map(sub)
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

/** Runs `convert` with `new RegExp(source)` reading the source as the draft does, as ECMAScript with the `u` flag (zod builds a `pattern` without it). */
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

/** The zod schema of a JSON Schema `root` whose `$ref`s resolve in `defs` (`#/$defs/<name>`). Throws when zod cannot read it. */
function compile(root: SchemaNode, defs: Record<string, SchemaNode>): z.ZodType {
  const rewritten: Record<string, SchemaNode> = {}
  for (const [name, def] of Object.entries(defs)) {
    const node = rewrite(def)
    rewritten[name] = node === true ? {} : node === false ? { not: {} } : node
  }
  const node = rewrite(root)
  return withUnicodePatterns(() => z.fromJSONSchema({ allOf: [node], $defs: rewritten } as Parameters<typeof z.fromJSONSchema>[0], { registry: z.registry() }))
}

const contract = new Map<string, z.ZodType>()
/** The zod shape of a contract schema file, `<stem>` or `<stem>#<def>` (`envelope#success`). */
function shape(name: string): z.ZodType {
  const hit = contract.get(name)
  if (hit) return hit
  const [stem, def] = name.split("#")
  const ref = def === undefined ? stem : `${stem}__${def}`
  if (!Object.hasOwn(bundled, ref)) throw new Error(`no contract schema ${name}`)
  const made = compile({ $ref: `#/$defs/${ref}` }, bundled)
  contract.set(name, made)
  return made
}

/** A zod schema's problems for a value it rejected: the deepest pointers first (under a union the shallow ones only say that no branch matched), two at most. */
function problemsOf(error: z.ZodError): string {
  const pointer = (path: PropertyKey[]) => path.map((p) => `/${String(p).replaceAll("~", "~0").replaceAll("/", "~1")}`).join("")
  return error.issues
    .map((issue) => ({ at: pointer(issue.path), message: issue.message }))
    .toSorted((a, b) => b.at.split("/").length - a.at.split("/").length)
    .slice(0, 2)
    .map((p) => `${p.at || "/"} ${p.message}`)
    .join("; ")
}
/** Why `schema` rejects `value`, or undefined when it accepts it. */
function rejection(schema: z.ZodType, value: unknown): string | undefined {
  const result = schema.safeParse(value)
  return result.success ? undefined : problemsOf(result.error)
}

// ---- the rules of the core: codes, conditions, the reserved arguments ----
type Code = { condition?: string; refused: boolean; retryable: boolean }
/** The core codes (core: errors): the only names outside the `<SUBJECT>_<CONDITION>` grammar are `INTERNAL` and `UNVERIFIABLE`. */
const CORE_CODES: Record<string, Code> = {
  INPUT_INVALID: { condition: "INVALID", refused: true, retryable: false },
  INPUT_CONFLICT: { condition: "CONFLICT", refused: true, retryable: false },
  INPUT_TOO_LARGE: { condition: "TOO_LARGE", refused: true, retryable: false },
  OPERATION_NOT_FOUND: { condition: "NOT_FOUND", refused: true, retryable: false },
  OPERATION_REQUIRED: { condition: "REQUIRED", refused: true, retryable: false },
  AUTHENTICATION_REQUIRED: { condition: "REQUIRED", refused: true, retryable: false },
  PLAN_STALE: { condition: "STALE", refused: true, retryable: false },
  CURSOR_INVALID: { condition: "INVALID", refused: true, retryable: false },
  IDEMPOTENCY_KEY_CONFLICT: { condition: "CONFLICT", refused: true, retryable: false },
  BATCH_INCOMPLETE: { condition: "INCOMPLETE", refused: false, retryable: false },
  INTERNAL: { refused: false, retryable: false },
  UNVERIFIABLE: { refused: false, retryable: false },
}
/** The code names of atip/1 that atip/2 no longer has: a tool that uses one is refused, never an alias. */
const RETIRED_CODES = ["USAGE", "UNKNOWN_COMMAND", "COMMAND_REQUIRED", "OPERATION_REUSED"]
const CODE_GRAMMAR = /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*_(INVALID|REQUIRED|NOT_FOUND|EXISTS|CONFLICT|STALE|EXPIRED|DENIED|UNSUPPORTED|TOO_LARGE|CORRUPT|UNAVAILABLE|FAILED|INCOMPLETE|TIMEOUT)$/
const NOT_REFUSALS = ["FAILED", "INCOMPLETE", "TIMEOUT"]
/** Fixed retryability of a condition; a `FAILED`, `INCOMPLETE` or `TIMEOUT` code may be registered either way. */
const CONDITION_RETRYABLE = ["UNAVAILABLE", "TIMEOUT"]
/** Table T3: the HTTP status of a condition; `AUTHENTICATION_REQUIRED` alone answers 401. */
const STATUS: Record<string, number> = {
  INVALID: 400, REQUIRED: 400, NOT_FOUND: 404, EXISTS: 409, CONFLICT: 409, STALE: 409, EXPIRED: 409, DENIED: 403, UNSUPPORTED: 501,
  TOO_LARGE: 413, CORRUPT: 500, UNAVAILABLE: 503, FAILED: 500, INCOMPLETE: 500, TIMEOUT: 504,
}
const conditionOf = (code: string): string | undefined => CORE_CODES[code]?.condition ?? CODE_GRAMMAR.exec(code)?.[2]
const isRefusalCode = (code: string): boolean | undefined => {
  if (CORE_CODES[code]) return CORE_CODES[code].refused
  const condition = conditionOf(code)
  return condition === undefined ? undefined : !NOT_REFUSALS.includes(condition)
}
/** The HTTP status of an error code (T3); a code outside the grammar is a failure of the tool: 500. */
function statusOf(code: string): number {
  if (code === "AUTHENTICATION_REQUIRED") return 401
  const condition = conditionOf(code)
  return condition === undefined ? 500 : STATUS[condition]
}
const SAFE = 9007199254740991

type Reserved = { valueType: string; repeatable?: boolean; domain?: JO; control: boolean; code?: string }
/** The reserved arguments (core: input document): their shapes are fixed. The six `control` arguments select a view or authorise an act. */
const RESERVED: Record<string, Reserved> = {
  commit: { valueType: "boolean", control: true, code: "PLAN_STALE" },
  planDigest: { valueType: "string", control: true, code: "PLAN_STALE" },
  limit: { valueType: "integer", domain: { minimum: 1 }, control: true },
  cursor: { valueType: "string", control: true, code: "CURSOR_INVALID" },
  all: { valueType: "boolean", control: true },
  fields: { valueType: "string", repeatable: true, control: true },
  dryRun: { valueType: "boolean", control: false },
  idempotencyKey: { valueType: "string", domain: { pattern: "^[!-~]{1,255}$" }, control: false, code: "IDEMPOTENCY_KEY_CONFLICT" },
  wait: { valueType: "boolean", control: false },
  timeout: { valueType: "string", control: false },
}
const CONTROL = Object.keys(RESERVED).filter((n) => RESERVED[n].control)
const FORBIDDEN_NAMES = ["json", "input", "help", "version"]
/** Core codes every `errors` answer holds; the codes of a feature an operation offers are added by `requiredCodes`. */
const ALWAYS_CODES = ["INPUT_INVALID", "INPUT_TOO_LARGE", "OPERATION_NOT_FOUND", "OPERATION_REQUIRED", "AUTHENTICATION_REQUIRED", "INTERNAL"]

// ---- JSON helpers ----
/** Whether a document's text holds no white space outside strings (every document is compact). */
function isCompact(text: string): boolean {
  let inString = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (inString) {
      if (c === "\\") i++
      else if (c === '"') inString = false
    } else if (c === '"') inString = true
    else if (c === " " || c === "\n" || c === "\t" || c === "\r") return false
  }
  return true
}
const unescapePointer = (token: string) => token.replaceAll("~1", "/").replaceAll("~0", "~")
const pointerTokens = (pointer: string): string[] => (pointer === "" ? [] : pointer.slice(1).split("/").map(unescapePointer))
/** The value an RFC 6901 pointer names in `doc`, and whether there is one. */
function pointerGet(doc: J, pointer: string): { found: boolean; value?: J } {
  let cur: J = doc
  for (const token of pointerTokens(pointer)) {
    if (Array.isArray(cur) && /^(0|[1-9][0-9]*)$/.test(token) && Number(token) < cur.length) cur = cur[Number(token)]
    else if (isObject(cur) && Object.hasOwn(cur, token)) cur = cur[token]
    else return { found: false }
  }
  return { found: true, value: cur }
}
/** A field path (Annex F1) as segments: the member and whether it is followed by `[]`. */
function parsePath(path: string): { key: string; array: boolean; bracket: boolean }[] | undefined {
  const out: { key: string; array: boolean; bracket: boolean }[] = []
  let i = 0
  while (i < path.length) {
    let key: string
    let bracket = false
    if (path[i] === "[") {
      const m = /^\["((?:[^"\\\u0000]|\\["\\])*)"\]/.exec(path.slice(i))
      if (!m) return undefined
      key = m[1].replace(/\\(["\\])/g, "$1")
      bracket = true
      i += m[0].length
    } else {
      const m = /^\.?([A-Za-z_][A-Za-z0-9_]*)/.exec(path.slice(i))
      if (!m || (m[0].startsWith(".") === (out.length === 0))) return undefined
      key = m[1]
      i += m[0].length
    }
    const array = path.startsWith("[]", i)
    if (array) i += 2
    out.push({ key, array, bracket })
  }
  return out
}

// ---- the catalog ----
type Catalog = {
  tool: string
  toolVersion: string
  binding: string
  level: string
  stdio: boolean
  tree: JO
  groups: Map<string, JO>
  ops: Map<string, JO>
  schemas: Map<string, JO>
  errors: JO[]
  warnings: JO[]
}
/** The operations of the tree in its order, groups left out. */
const opIds = (cat: Catalog) => (cat.tree.operations as JO[]).filter((e) => e.kind !== "group").map((e) => String(e.operation))
const asList = (v: J | undefined): J[] => (Array.isArray(v) ? v : [])

/** An operation's full argument set (Annex S2): its own objects, the shared and reserved ones it names, and `fields` when an output declares it. */
function fullArguments(op: JO, tree: JO): JO[] {
  const shared = new Map(asList(tree.arguments).map((a) => [String((a as JO).name), a as JO]))
  const out: JO[] = []
  for (const a of asList(op.arguments)) {
    if (isObject(a)) out.push(a)
    else if (isStr(a)) {
      const found = shared.get(a)
      if (found) out.push(found)
      else if (RESERVED[a]) out.push(reservedArgument(a))
    }
  }
  if (asList(op.outputs).some((o) => isObject(o) && o.fields !== undefined) && !out.some((a) => a.name === "fields")) out.push(reservedArgument("fields"))
  return out
}
function reservedArgument(name: string): JO {
  const r = RESERVED[name]
  const arg: JO = { name, valueType: r.valueType }
  if (r.repeatable) arg.repeatable = true
  if (r.domain) arg.domain = r.domain
  return arg
}
const argType = (a: JO) => (isStr(a.valueType) ? a.valueType : "string")
const argRepeatable = (a: JO) => a.repeatable === true

/** The schema of one argument's value: its value type, `possibleValues` and `domain` (core: input document). */
function valueSchema(a: JO): JO {
  const type = argType(a)
  const domain = isObject(a.domain) ? a.domain : {}
  let base: JO
  if (type === "boolean") base = { type: "boolean" }
  else if (type === "integer") {
    base = { type: "integer" }
    if (domain.minimum === undefined && domain.exclusiveMinimum === undefined) base.minimum = -SAFE
    if (domain.maximum === undefined && domain.exclusiveMaximum === undefined) base.maximum = SAFE
  } else if (type === "number") base = { type: "number" }
  else if (type === "enum") base = { type: "string", enum: a.possibleValues ?? [] }
  else if (type === "json") base = { type: ["string", "number", "boolean", "object", "array"] }
  else base = { type: "string" }
  return { ...base, ...domain }
}
/** The `Input` schema an operation's argument set derives (core: input document). */
function deriveInput(args: JO[]): JO {
  const properties: JO = {}
  const required: string[] = []
  for (const a of args) {
    const element = valueSchema(a)
    let prop: JO = element
    if (argRepeatable(a)) {
      prop = { type: "array", items: element }
      if (a.required === true) prop.minItems = 1
    }
    if (isStr(a.help)) prop.description = a.help
    if (a.default !== undefined) prop.default = a.default
    properties[String(a.name)] = prop
    if (a.required === true) required.push(String(a.name))
  }
  const input: JO = { type: "object", additionalProperties: false, properties }
  if (required.length) input.required = required
  return input
}

/** Every `#/schemas/<Name>` a schema names, in schema positions. */
function schemaRefs(schema: J): string[] {
  const names: string[] = []
  walkSchemas(schema, (node) => {
    const m = typeof node.$ref === "string" ? /^#\/schemas\/([^/]+)$/.exec(node.$ref) : null
    if (m) names.push(m[1])
  })
  return names
}
/** The schemas reached from `roots` through `#/schemas/` refs. */
function reach(schemas: JO, roots: string[]): Set<string> {
  const seen = new Set<string>()
  const todo = [...roots]
  while (todo.length) {
    const name = todo.pop() as string
    if (seen.has(name) || !Object.hasOwn(schemas, name)) continue
    seen.add(name)
    todo.push(...schemaRefs(schemas[name]))
  }
  return seen
}
const dataRefs = (op: JO): string[] =>
  asList(op.outputs)
    .filter((o): o is JO => isObject(o) && o.batch !== true && o.kind !== "artifact")
    .map((o) => String(o.schemaRef).replace("#/schemas/", ""))

/** The operation document after `cli` and the batch and artifact members are left out (a catalog served by HTTP or MCP). */
function projectOperation(op: JO): JO {
  const out = clone(op)
  out.arguments = asList(out.arguments).map((a) => (isObject(a) ? omit(a, ["cli"]) : a))
  out.input = omit(out.input as JO, ["batch", "maxItems"])
  out.outputs = asList(out.outputs).filter((o) => isObject(o) && o.batch !== true && o.kind !== "artifact")
  return out
}
const hasPathArgument = (cat: Catalog, op: JO) => fullArguments(op, cat.tree).some((a) => argType(a) === "path")

/** The catalog a binding serves, from the full (CLI) catalog: no `cli`, no batch, no `path` argument without a shared file system. */
function projectCatalog(cli: Catalog, binding: string, stdio = false): Catalog {
  const keepPath = binding === "cli" || (binding === "mcp" && stdio)
  const ops = new Map<string, JO>()
  const schemas = new Map<string, JO>()
  for (const id of opIds(cli)) {
    const op = cli.ops.get(id) as JO
    if (!keepPath && hasPathArgument(cli, op)) continue
    const projected = binding === "cli" ? clone(op) : projectOperation(op)
    ops.set(id, projected)
    const answer = clone(cli.schemas.get(id) as JO)
    const all = answer.schemas as JO
    const keep = reach(all, [...asList(projected.outputs).flatMap((o) => (isObject(o) ? [o.schemaRef, o.eventRef] : [])).filter(isStr).map((r) => r.replace("#/schemas/", ""))])
    for (const name of Object.keys(all)) if (name !== "Input" && !keep.has(name)) delete all[name]
    schemas.set(id, answer)
  }
  const keepEntry = (e: JO) => (e.kind === "group" ? [...ops.keys()].some((id) => id.startsWith(`${e.operation}_`)) : ops.has(String(e.operation)))
  const tree = clone(cli.tree)
  tree.binding = binding
  tree.operations = asList(tree.operations).filter((e) => keepEntry(e as JO))
  if (binding !== "cli" && Array.isArray(tree.arguments))
    tree.arguments = tree.arguments.map((a) => omit(a as JO, ["cli"]))
  const groups = new Map<string, JO>()
  for (const [id, g] of cli.groups) {
    if (![...ops.keys()].some((o) => o.startsWith(`${id}_`))) continue
    const copy = clone(g)
    copy.operations = asList(copy.operations).filter((e) => keepEntry(e as JO))
    groups.set(id, copy)
  }
  return { ...cli, binding, stdio, tree, groups, ops, schemas, errors: clone(cli.errors), warnings: clone(cli.warnings) }
}

// ---- the derived surfaces (core: self-description; T3b) ----
const ERROR_FRAGMENT: JO = {
  type: "object",
  required: ["code", "message", "retryable", "refused"],
  properties: { code: { type: "string" }, message: { type: "string" }, retryable: { type: "boolean" }, refused: { type: "boolean" } },
}
const META_FRAGMENT: JO = {
  type: "object",
  required: ["contract", "contractVersion", "schemaVersion", "tool", "toolVersion"],
  properties: {
    contract: { const: "atip/2" },
    contractVersion: { type: "string" },
    schemaVersion: { type: "string" },
    tool: { type: "string" },
    toolVersion: { type: "string" },
  },
}
/** The schema of a cut node's resolution (Annex F5): through `$ref` and the null-admitting union to the object or array schema. */
function cutNode(schemas: JO, node: J | undefined): JO | undefined {
  let cur = node
  for (let guard = 0; guard < 50 && isObject(cur); guard++) {
    if (typeof cur.$ref === "string") cur = schemas[cur.$ref.replace("#/schemas/", "")]
    else if (Array.isArray(cur.anyOf) && cur.anyOf.length === 2 && cur.anyOf.some((b) => isObject(b) && b.type === "null"))
      cur = cur.anyOf.find((b) => !(isObject(b) && b.type === "null"))
    else return cur
  }
  return undefined
}
/** The output schemas of an operation with the `required` of every object cut node removed (what a projected `data` validates against, F5). */
function relaxedSchemas(op: JO, answer: JO): JO {
  const schemas = clone(answer.schemas as JO)
  for (const out of asList(op.outputs)) {
    if (!isObject(out) || !isObject(out.fields)) continue
    const relax = (node: JO | undefined) => {
      if (node && node.type !== "array") delete node.required
      return node
    }
    let cur = cutNode(schemas, schemas[String(out.schemaRef).replace("#/schemas/", "")])
    for (const token of pointerTokens(String(out.fields.records))) cur = cutNode(schemas, isObject(cur?.properties) ? (cur.properties as JO)[token] : undefined)
    if (cur?.type === "array") cur = cutNode(schemas, cur.items)
    const record = relax(cur)
    for (const path of [...asList(out.fields.paths), ...asList(out.fields.keep), ...asList(out.fields.default)]) {
      let at = record
      for (const seg of parsePath(String(path)) ?? []) {
        if (!at) break
        const props = isObject(at.properties) ? (at.properties as JO) : {}
        const next = Object.hasOwn(props, seg.key) ? props[seg.key] : isObject(at.additionalProperties) ? at.additionalProperties : undefined
        at = relax(cutNode(schemas, next))
        if (seg.array && at) at = relax(cutNode(schemas, at.items))
      }
    }
  }
  return schemas
}
/** The schemas of an operation as a derived surface carries them: cut nodes relaxed, `#/schemas/X` rewritten by `target`, `Input` left out. */
function surfaceSchemas(op: JO, answer: JO, target: (name: string) => string): JO {
  const out: JO = {}
  const rewriteRefs = (schema: J): J => {
    const copy = clone(schema)
    walkSchemas(copy, (node) => {
      if (typeof node.$ref === "string" && node.$ref.startsWith("#/schemas/")) node.$ref = target(node.$ref.slice("#/schemas/".length))
    })
    return copy
  }
  const relaxed = relaxedSchemas(op, answer)
  for (const [name, schema] of Object.entries(relaxed)) if (name !== "Input") out[name] = rewriteRefs(schema)
  return out
}
/** `data` of a success: the schema of the one report output, or a `oneOf` of them. */
const dataSchema = (op: JO, target: (name: string) => string): JO => {
  const refs = dataRefs(op).map((n) => ({ $ref: target(n) }))
  return refs.length === 1 ? refs[0] : { oneOf: refs }
}
/** The operation id as a regular expression (core 4.1.1): the `operation` member of every umbrella tool. */
const OPERATION_ID_PATTERN = "^[a-z][a-z0-9]*(-[a-z0-9]+)*(_[a-z][a-z0-9]*(-[a-z0-9]+)*)*$"
const UMBRELLA_INPUT: JO = {
  type: "object",
  required: ["operation"],
  additionalProperties: false,
  properties: { operation: { type: "string", pattern: OPERATION_ID_PATTERN }, arguments: { type: "object" } },
}
const UMBRELLA_OUTPUT: JO = { type: "object", required: ["ok", "meta"], properties: { ok: { type: "boolean" }, data: {}, error: ERROR_FRAGMENT, meta: META_FRAGMENT } }
const DISCOVER = 'Call read with {"operation":"schema"} to discover the operations.'
/** The MCP `tools/list` (MCP binding 5.2): fixed, three umbrella tools by effect, whatever the catalog holds. */
const MCP_TOOLS: JO[] = [
  { name: "read", description: `read: run an operation that only reads. ${DISCOVER}`, inputSchema: UMBRELLA_INPUT, outputSchema: UMBRELLA_OUTPUT, annotations: { readOnlyHint: true } },
  { name: "write", description: `write: run an operation that writes. ${DISCOVER}`, inputSchema: UMBRELLA_INPUT, outputSchema: UMBRELLA_OUTPUT, annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false } },
  {
    name: "destructive",
    description: `destructive: run an operation that deletes or rewrites data; without commit it only previews. ${DISCOVER}`,
    inputSchema: UMBRELLA_INPUT,
    outputSchema: UMBRELLA_OUTPUT,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
  },
]
const MCP_TOOL_NAMES = MCP_TOOLS.map((t) => String(t.name))
/** The one MCP revision the binding speaks (binding-mcp 1.2). */
const MCP_REVISION = "2026-07-28"
const STATUS_TEXT: Record<number, string> = {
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
}
const ENVELOPE_JSON = (data: JO): JO => ({
  type: "object",
  required: ["ok", "data", "meta"],
  properties: { ok: { const: true }, data, meta: META_FRAGMENT },
})
/** The HTTP statuses an operation's failures map to (T3): its declared codes and its implied ones, the CLI-only `INPUT_CONFLICT` and `BATCH_INCOMPLETE` excepted, and `415`, which T10 step 2 gives every operation route (HTTP binding 5.2.1). `405` is never listed: a response belongs to a method. */
function failureStatuses(cat: Catalog, op: JO): number[] {
  const codes = [...asList(op.errors).map(String), ...impliedCodes(op, fullArguments(op, cat.tree)).filter((c) => !["INPUT_CONFLICT", "BATCH_INCOMPLETE"].includes(c))]
  return [...new Set([...codes.map(statusOf), 415])].toSorted((a, b) => a - b)
}
/** The OpenAPI 3.1 document of a catalog: a pure function of it, one path per operation in catalog order. */
function deriveOpenApi(cat: Catalog): JO {
  const paths: JO = {}
  const schemas: JO = { FailureEnvelope: { type: "object", required: ["ok", "error", "meta"], properties: { ok: { const: false }, error: ERROR_FRAGMENT, meta: META_FRAGMENT } } }
  for (const id of opIds(cat)) {
    const op = cat.ops.get(id) as JO
    const answer = cat.schemas.get(id) as JO
    const target = (n: string) => `#/components/schemas/${id}.${n}`
    for (const [name, schema] of Object.entries(surfaceSchemas(op, answer, target))) schemas[`${id}.${name}`] = schema
    const input = (answer.schemas as JO).Input as JO
    const stream = asList(op.outputs).find((o): o is JO => isObject(o) && o.kind === "stream")
    const ok = op.async !== undefined ? 202 : 200
    const responses: JO = {}
    responses[ok] = stream
      ? {
          description: STATUS_TEXT[ok],
          content: {
            "text/event-stream": {
              schema: { type: "string" },
              "x-atip-stream": { eventRef: target(nameOfRef(String(stream.eventRef))), schemaRef: target(nameOfRef(String(stream.schemaRef))) },
            },
          },
        }
      : { description: STATUS_TEXT[ok], content: { "application/json": { schema: ENVELOPE_JSON(dataSchema(op, target)) } } }
    for (const status of failureStatuses(cat, op))
      responses[status] = { description: STATUS_TEXT[status], content: { "application/json": { schema: { $ref: "#/components/schemas/FailureEnvelope" } } } }
    const post: JO = { operationId: id, summary: op.summary as J }
    if (op.effectNote !== undefined) post.description = op.effectNote
    post["x-atip-effect"] = op.effect as J
    if (op.idempotency !== undefined) post["x-atip-idempotency"] = op.idempotency
    post.requestBody = { required: true, content: { "application/json": { schema: input } } }
    post.responses = responses
    paths[`/${id.split("_").join("/")}`] = { post }
  }
  const named = ["schema", ...(cat.level === "L2" ? ["skills_show"] : [])]
  return {
    openapi: "3.1.1",
    info: {
      title: cat.tool,
      version: cat.toolVersion,
      description: `${cat.tool} over HTTP: every operation is a POST with a JSON body. The operation ${named[0]} describes every operation, argument and error${named[1] ? `; the guide is the operation ${named[1]}` : ""}.`,
      "x-atip": { contract: "atip/2", contractVersion: "2.0", level: cat.level },
    },
    paths,
    components: { schemas },
  }
}
/** The failure statuses of the operations and implied codes: the codes an operation document leaves implied (Annex S2 rule 5). */
function impliedCodes(op: JO, args: JO[]): string[] {
  const names = new Set(args.map((a) => String(a.name)))
  const codes = ["INPUT_INVALID", "INPUT_CONFLICT", "INPUT_TOO_LARGE", "OPERATION_NOT_FOUND", "OPERATION_REQUIRED", "AUTHENTICATION_REQUIRED", "INTERNAL"]
  for (const name of names) {
    const code = RESERVED[name]?.code
    if (code && !codes.includes(code)) codes.push(code)
  }
  if (isObject(op.input) && op.input.batch === true) codes.push("BATCH_INCOMPLETE")
  return codes
}

/** The ids of the tree entries one word below `group` (`""`: the root entries): the direct children (core 4.1.2). */
function childrenOf(cat: Catalog, group: string): string[] {
  const depth = group === "" ? 1 : group.split("_").length + 1
  return asList(cat.tree.operations)
    .filter(isObject)
    .map((e) => String(e.operation))
    .filter((id) => (group === "" || id.startsWith(`${group}_`)) && id.split("_").length === depth)
}
/** The ids valid at the position of `named`, an id the caller wrote that is no operation: the children of the deepest group that is a proper prefix of it, else the root entries (core 4.1.2). */
function expectedAt(cat: Catalog, named: string): string[] {
  const words = named.split("_")
  for (let n = words.length - 1; n >= 1; n--) {
    const prefix = words.slice(0, n).join("_")
    if (cat.groups.has(prefix)) return childrenOf(cat, prefix)
  }
  return childrenOf(cat, "")
}
/** The group (`""` the root) whose children `expected` lists; undefined when it lists no group's children. */
function groupOf(cat: Catalog, expected: J | undefined): string | undefined {
  if (expected === undefined) return undefined
  return ["", ...cat.groups.keys()].find((g) => same(childrenOf(cat, g), expected))
}
/** The `expected` of `OPERATION_REQUIRED` for the group (or `""`, the root) the request named. */
const requiredExpected = (cat: Catalog, group: string): string[] => childrenOf(cat, group)

/**
 * What the `schema` operation answers for `args` (core: self-description), from a catalog: the `data` of the answer, or the
 * failure code when nothing answers.
 */
function expectedSchemaData(cat: Catalog, args: JO): { data?: JO; code?: string } {
  const has = (k: string) => args[k] !== undefined && args[k] !== false
  if (has("errors")) return { data: { kind: "errors", errors: cat.errors } }
  if (has("warnings")) return { data: { kind: "warnings", warnings: cat.warnings } }
  if (has("error")) {
    const entry = cat.errors.find((e) => e.code === args.error)
    return entry ? { data: { kind: "error", error: entry } } : { code: "INPUT_INVALID" }
  }
  if (has("warning")) {
    const entry = cat.warnings.find((e) => e.code === args.warning)
    return entry ? { data: { kind: "warning", warning: entry } } : { code: "INPUT_INVALID" }
  }
  if (has("operation")) {
    const id = String(args.operation)
    if (args.schemas === true) {
      const answer = cat.schemas.get(id)
      if (answer) return { data: answer }
      return { code: cat.groups.has(id) ? "INPUT_INVALID" : "OPERATION_NOT_FOUND" }
    }
    if (cat.ops.has(id)) return { data: cat.ops.get(id) as JO }
    if (cat.groups.has(id)) return { data: cat.groups.get(id) as JO }
    return { code: "OPERATION_NOT_FOUND" }
  }
  return { data: cat.tree }
}

// ---- user schemas (an operation's `schemas`) read with zod ----
const compiled = new Map<string, z.ZodType>()
/** The zod shape of `root`, a schema whose `#/schemas/X` refs resolve in `schemas` and whose `https://atip.dev/2/…` refs resolve in the contract. Throws when zod cannot read it. */
function compileUser(root: SchemaNode, schemas: JO): z.ZodType {
  const key = canonical([root, schemas])
  const hit = compiled.get(key)
  if (hit) return hit
  const fix = (schema: J): SchemaNode => {
    const copy = clone(schema) as SchemaNode
    walkSchemas(copy as JO, (node) => {
      if (typeof node.$ref !== "string") return
      const local = /^#\/schemas\/([^/]+)$/.exec(node.$ref)
      if (local) {
        if (!Object.hasOwn(schemas, local[1])) throw new Error(`can't resolve reference ${node.$ref}`)
        node.$ref = `#/$defs/S__${local[1]}`
        return
      }
      const m = REF.exec(node.$ref)
      if (!m || (m[1] === undefined && m[2] === undefined) || !loaded.has(`${m[1]}.schema.json`)) throw new Error(`can't resolve reference ${node.$ref}`)
      node.$ref = `#/$defs/${m[1]}${m[2] !== undefined ? `__${m[2]}` : ""}`
    })
    return copy
  }
  const defs: Record<string, SchemaNode> = { ...bundled }
  for (const [name, schema] of Object.entries(schemas)) defs[`S__${name}`] = fix(schema)
  const made = compile(fix(root), defs)
  compiled.set(key, made)
  return made
}
/** The validator of one named schema of an operation's `schemas` answer. */
const namedShape = (schemas: JO, name: string): z.ZodType => compileUser({ $ref: `#/schemas/${name}` }, schemas)
const nameOfRef = (ref: string) => ref.replace("#/schemas/", "")

// ---- checks of the arguments of an operation ----
const NUMERIC_KEYWORDS = ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf"]
const STRING_KEYWORDS = ["minLength", "maxLength", "pattern"]
const STRUCTURAL_KEYWORDS = ["type", "enum", "const", "properties", "required", "additionalProperties", "items"]
const DOMAIN_ANNOTATIONS = ["title", "description", "$comment", "format"]
const DOMAIN_KEYWORDS: Record<string, string[]> = {
  integer: NUMERIC_KEYWORDS,
  number: NUMERIC_KEYWORDS,
  string: STRING_KEYWORDS,
  path: STRING_KEYWORDS,
  json: [...NUMERIC_KEYWORDS, ...STRING_KEYWORDS, ...STRUCTURAL_KEYWORDS],
}

/**
 * The I-Regexp (RFC 9485) syntax of the body of a domain pattern, with the restrictions of Annex V2: no `|` outside
 * parentheses, no `.`, `^` or `$` outside a character class, no `\-` outside a class, no `&&` or `~~` inside one; besides the
 * general categories, the one binary property `White_Space`. Returns the first problem, or undefined.
 */
function iregexpProblem(body: string): string | undefined {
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

/** Annex V: a domain keeps to its value type's profile; patterns have the I-Regexp form; integer bounds are safe. */
function domainProblems(type: string, domain: JO, where: string, out: string[], nested = false): void {
  const allowed = DOMAIN_KEYWORDS[type]
  if (!allowed) return void out.push(`${where}: a ${type} argument has no domain`)
  for (const [key, value] of Object.entries(domain)) {
    if (DOMAIN_ANNOTATIONS.includes(key)) continue
    if (!allowed.includes(key)) {
      out.push(`${where}: domain keyword ${key} is outside the profile of ${type} (Annex V1)`)
      continue
    }
    if (key === "pattern") {
      const pattern = String(value)
      const body = pattern.startsWith("^") && pattern.endsWith("$") && pattern.length >= 2 ? pattern.slice(1, -1) : undefined
      const problem = body === undefined ? "is not ^…$" : iregexpProblem(body)
      if (problem) out.push(`${where}: pattern ${pattern} ${problem} (Annex V2)`)
    }
    if (type === "integer" && NUMERIC_KEYWORDS.includes(key) && key !== "multipleOf" && (typeof value !== "number" || Math.abs(value) > SAFE))
      out.push(`${where}: integer bound ${key} ${String(value)} is outside ±(2^53-1) (Annex V3)`)
    if (type === "json" && !nested && key === "properties" && isObject(value))
      for (const [name, child] of Object.entries(value)) if (isObject(child)) domainProblems("json", child, `${where}.${name}`, out, true)
    if (type === "json" && (key === "items" || key === "additionalProperties") && isObject(value)) domainProblems("json", value, `${where}.${key}`, out, true)
  }
}

/** The value an argument has when the caller leaves it out: its declared `default`, `false` for a boolean (core 4.2.1). */
const defaultOf = (args: JO[] | undefined, name: string): J | undefined => {
  const a = args?.find((x) => x.name === name)
  if (!a) return args === undefined ? false : undefined
  return a.default !== undefined ? (a.default as J) : argType(a) === "boolean" ? false : undefined
}

/** Whether `doc` gives the argument `name`: present with a value other than the argument's default (core 12.5.3). Without the declarations, only the `false` of a boolean is the default. */
const given = (doc: JO, name: string, args?: JO[]) => Object.hasOwn(doc, name) && !same(doc[name], defaultOf(args, name))

/** The stateless relations of an operation (`constraints` and the reserved pair `commit` and `planDigest`) over one input document. */
function constraintProblems(op: JO, args: JO[], doc: JO): string[] {
  const out: string[] = []
  const names = new Set(args.map((a) => String(a.name)))
  for (const c of asList(op.constraints)) {
    if (!isObject(c)) continue
    const list = asList(c.names).map(String)
    const n = list.filter((x) => given(doc, x, args)).length
    if (c.rule === "atLeastOne" && n < 1) out.push(`none of ${list.join(", ")} is given (atLeastOne)`)
    if (c.rule === "exactlyOne" && n !== 1) out.push(`${n} of ${list.join(", ")} are given (exactlyOne)`)
    if (c.rule === "atMostOne" && n > 1) out.push(`${n} of ${list.join(", ")} are given (atMostOne)`)
    if ((c.rule === "requires" || c.rule === "forbids") && isObject(c.if)) {
      const cond = c.if
      const holds = conditionHolds(cond, doc, args)
      if (holds && c.rule === "requires") for (const t of asList(c.require)) if (!given(doc, String(t), args)) out.push(`${String(cond.name)} requires ${String(t)}`)
      if (holds && c.rule === "forbids") for (const t of asList(c.forbid)) if (given(doc, String(t), args)) out.push(`${String(cond.name)} forbids ${String(t)}`)
    }
  }
  if (names.has("commit") && names.has("planDigest")) {
    if (given(doc, "commit", args) !== given(doc, "planDigest", args)) out.push("commit and planDigest require each other")
  }
  return out
}

/** Whether the `if` of a `requires` or `forbids` constraint holds: its argument is given and, with `in`, has one of those values. */
const conditionHolds = (cond: JO, doc: JO, args?: JO[]): boolean =>
  given(doc, String(cond.name), args) && (cond.in === undefined || [doc[String(cond.name)]].flat().some((v) => asList(cond.in).includes(v)))

/** The arguments a caller can add to `doc` to satisfy a constraint of `op` that it breaks and that refuses with `error`'s code (core 12.5.3): every name of an `atLeastOne` or `exactlyOne` none of whose names is given, and each missing `require` name of a `requires` whose `if` holds. A constraint without `code` refuses with `INPUT_INVALID`, reason `CONSTRAINT`, and so does the pairing of `commit` and `planDigest` when `names` (the full argument set's) holds both (core 7.5.3): the one of the two the document lacks. */
function addableArguments(op: JO, args: JO[], doc: JO, error: JO): string[] {
  const names = args.map((a) => String(a.name))
  const unnamed = error.code === "INPUT_INVALID" && error.reason === "CONSTRAINT"
  const out: string[] = []
  if (unnamed && names.includes("commit") && names.includes("planDigest") && given(doc, "commit", args) !== given(doc, "planDigest", args))
    out.push(given(doc, "commit", args) ? "planDigest" : "commit")
  for (const c of asList(op.constraints)) {
    if (!isObject(c) || !(typeof c.code === "string" ? c.code === error.code : unnamed)) continue
    const listed = asList(c.names).map(String)
    if ((c.rule === "atLeastOne" || c.rule === "exactlyOne") && !listed.some((x) => given(doc, x, args))) out.push(...listed)
    if (c.rule === "requires" && isObject(c.if) && conditionHolds(c.if, doc, args)) out.push(...asList(c.require).map(String).filter((t) => !given(doc, t, args)))
  }
  return out
}

/** Why `doc` is not a complete input document of `op`: its `Input`, the requirements, the constraints; `missing` names the required arguments a hint leaves to the caller. */
function inputProblems(cat: Catalog, op: JO, doc: JO, missing: string[] = []): string[] {
  const args = fullArguments(op, cat.tree)
  const input = deriveInput(args)
  if (missing.length) input.required = asList(input.required).filter((n) => !missing.includes(String(n)))
  const why = rejection(compile(input, {}), doc)
  if (why) return [`${why} (Input)`]
  return missing.length ? [] : constraintProblems(op, args, doc)
}

// ---- the catalog: Annex S2 and the rules of each binding's catalog ----
/** The codes an operation document must leave implied and the registry must hold, for the features the catalog offers. */
function requiredCodes(cat: Catalog): string[] {
  const codes = new Set(ALWAYS_CODES)
  for (const op of cat.ops.values()) for (const c of impliedCodes(op, fullArguments(op, cat.tree))) if (c !== "INPUT_CONFLICT" && c !== "BATCH_INCOMPLETE") codes.add(c)
  for (const op of cat.ops.values()) if (isObject(op.input) && op.input.batch === true) codes.add("BATCH_INCOMPLETE")
  return [...codes]
}

function argumentProblems(cat: Catalog, a: JO, where: string, out: string[]): void {
  const name = String(a.name)
  const type = argType(a)
  if (/Id$/.test(name)) out.push(`${where}: argument ${name} ends in Id (core: operation identity)`)
  if (FORBIDDEN_NAMES.includes(name)) out.push(`${where}: no operation defines an argument named ${name}`)
  const r = RESERVED[name]
  if (r) {
    if (type !== r.valueType || argRepeatable(a) !== (r.repeatable === true)) out.push(`${where}: reserved argument ${name} has its fixed shape (${r.valueType}${r.repeatable ? ", repeatable" : ""}), not ${type}`)
    if (r.domain && (!isObject(a.domain) || Object.entries(r.domain).some(([k, v]) => !same(a.domain?.[k], v)))) out.push(`${where}: reserved argument ${name} keeps the domain ${JSON.stringify(r.domain)}`)
  }
  if (type === "boolean" && (a.default !== undefined || a.required === true || argRepeatable(a))) out.push(`${where}: a boolean argument is never required or repeatable and has no default`)
  if (a.required === true && a.default !== undefined) out.push(`${where}: a required argument has no default`)
  if (type === "enum") {
    const values = asList(a.possibleValues)
    for (const d of [a.default].flat().filter((x) => x !== undefined)) if (!values.includes(d)) out.push(`${where}: default ${String(d)} is not in possibleValues`)
  }
  if (isObject(a.domain)) {
    domainProblems(type, a.domain, where, out)
    if (a.default !== undefined && a.default !== null) {
      const element = shapeOf(valueSchema(a))
      for (const d of argRepeatable(a) ? asList(a.default) : [a.default]) {
        const why = rejection(element, d)
        if (why) out.push(`${where}: default ${JSON.stringify(d)} is outside the domain (${why})`)
      }
    }
  }
  if (a.default !== undefined && !isObject(a.domain)) {
    const element = shapeOf(valueSchema(a))
    for (const d of argRepeatable(a) ? asList(a.default) : [a.default]) {
      const why = rejection(element, d)
      if (why) out.push(`${where}: default ${JSON.stringify(d)} does not fit the value type (${why})`)
    }
  }
  const cli = isObject(a.cli) ? a.cli : undefined
  if (cli) {
    if (cat.binding !== "cli") out.push(`${where}: a catalog served by ${cat.binding} carries no cli member (Annex S2 rule 17)`)
    if (cli.variadic === true && (cli.position === undefined || !argRepeatable(a))) out.push(`${where}: cli.variadic needs cli.position and a repeatable argument`)
    if (cli.count === true && (type !== "integer" || argRepeatable(a))) out.push(`${where}: cli.count is for a single integer argument`)
    if (cli.commaList === true) {
      if (!argRepeatable(a) || !["string", "integer", "number", "path", "enum"].includes(type)) out.push(`${where}: cli.commaList needs a repeatable string, integer, number, path or enum argument`)
      if (asList(a.possibleValues).some((v) => String(v).includes(","))) out.push(`${where}: a comma list's values hold no comma`)
      if (isObject(a.domain) && typeof a.domain.pattern === "string" && /,|\[\^|\\S|\.\*/.test(a.domain.pattern) && !/^\^\[[a-z0-9-]*\]/.test(a.domain.pattern))
        out.push(`${where}: a comma list's pattern must not admit a comma`)
    }
  }
  if (type === "path" && cat.binding === "http") out.push(`${where}: an HTTP catalog has no path argument (no shared file system)`)
  if (type === "path" && cat.binding === "mcp" && !cat.stdio) out.push(`${where}: an MCP catalog not served over stdio has no path argument`)
}
/** The validator of a bare value schema (an argument's element), cached. */
const shapes = new Map<string, z.ZodType>()
function shapeOf(schema: JO): z.ZodType {
  const key = canonical(schema)
  let hit = shapes.get(key)
  if (!hit) {
    hit = compile(schema, {})
    shapes.set(key, hit)
  }
  return hit
}

/** Annex F: the declared `fields` of an output are consistent. */
function fieldsProblems(op: JO, out: JO, schemas: JO, where: string, problems: string[]): void {
  const fields = out.fields as JO
  const paths = asList(fields.paths).map(String)
  const keep = asList(fields.keep).map(String)
  const dflt = asList(fields.default).map(String)
  for (const p of dflt) if (!paths.includes(p)) problems.push(`${where}: default path ${p} is not in paths (Annex S2 rule 10)`)
  for (const p of keep) if (paths.includes(p)) problems.push(`${where}: ${p} is both kept and selectable (Annex S2 rule 10)`)
  const root = schemas[nameOfRef(String(out.schemaRef))]
  if (root === undefined) return
  let cur: JO | undefined = cutNode(schemas, root as J)
  for (const token of pointerTokens(String(fields.records))) {
    const next: J | undefined = isObject(cur?.properties) ? (cur.properties as JO)[token] : undefined
    cur = next === undefined ? undefined : cutNode(schemas, next)
    if (!cur) return void problems.push(`${where}: records ${String(fields.records)} leaves the declared members at ${token} (Annex S2 rule 10)`)
  }
  if (cur?.type === "array") cur = cutNode(schemas, cur.items)
  for (const p of [...paths, ...keep]) {
    const segs = parsePath(p)
    if (!segs) {
      problems.push(`${where}: ${p} is not a field path (Annex F1)`)
      continue
    }
    let at = cur
    for (const [i, seg] of segs.entries()) {
      if (!at) break
      const props = isObject(at.properties) ? (at.properties as JO) : {}
      const declared = Object.hasOwn(props, seg.key)
      const identifier = /^[A-Za-z_][A-Za-z0-9_]*$/.test(seg.key)
      if (seg.bracket === identifier) problems.push(`${where}: ${p} writes ${seg.key} ${seg.bracket ? "in brackets although it is an identifier" : "without brackets although it is not an identifier"} (Annex S2 rule 14)`)
      if (!declared) {
        const mapNode = isObject(at.additionalProperties) || at.additionalProperties === true
        if (mapNode && i > 0 && Object.keys(props).length === 0) {
          at = isObject(at.additionalProperties) ? cutNode(schemas, at.additionalProperties) : undefined
          if (seg.array && at) at = cutNode(schemas, at.items)
          continue
        }
        problems.push(`${where}: path ${p} names ${seg.key}, which is not declared (Annex S2 rule 10)`)
        at = undefined
        break
      }
      at = cutNode(schemas, props[seg.key] as J)
      if (seg.array) {
        if (!at || at.type !== "array") {
          problems.push(`${where}: path ${p} goes through ${seg.key}[] but it is not an array (Annex F1)`)
          at = undefined
          break
        }
        at = cutNode(schemas, at.items)
      } else if (at?.type === "array" && i < segs.length - 1) {
        problems.push(`${where}: path ${p} goes through the array ${seg.key} without [] (Annex F1)`)
        at = undefined
        break
      }
    }
  }
}

/** Annex S2 rule 15: a member that holds its default value is absent from every document. */
function defaultProblems(cat: Catalog, out: string[]): void {
  for (const e of asList(cat.tree.operations) as JO[]) if (e.kind === "operation") out.push(`tree entry ${String(e.operation)}: kind operation is the default and is omitted (Annex S2 rule 15)`)
  const args: [string, JO][] = (asList(cat.tree.arguments) as JO[]).map((a) => [`tree argument ${String(a.name)}`, a])
  for (const [id, op] of cat.ops) {
    for (const a of asList(op.arguments)) if (isObject(a)) args.push([`${id} argument ${String(a.name)}`, a])
    for (const o of asList(op.outputs) as JO[]) {
      if (o.kind === "report") out.push(`${id}: output kind report is the default and is omitted (Annex S2 rule 15)`)
      if (o.schemaVersion === "1.0") out.push(`${id}: output schemaVersion 1.0 is the default and is omitted (Annex S2 rule 15)`)
    }
    if (isObject(op.input) && op.input.batch === false) out.push(`${id}: input.batch false is the default and is omitted (Annex S2 rule 15)`)
  }
  for (const [where, a] of args) {
    const type = argType(a)
    const defaults: [string, boolean][] = [
      ["required", a.required === false],
      ["repeatable", a.repeatable === false],
      ["valueType", a.valueType === "string"],
      ["default", a.default === null || (type === "boolean" && a.default === false) || (isObject(a.cli) && a.cli.count === true && a.default === 0)],
    ]
    for (const [member, atDefault] of defaults) if (atDefault) out.push(`${where}: ${member} holds its default and is omitted (Annex S2 rule 15)`)
    if (isObject(a.cli)) for (const k of ["variadic", "commaList", "count"]) if (a.cli[k] === false) out.push(`${where}: cli.${k} false is the default and is omitted (Annex S2 rule 15)`)
  }
}

/** Every rule of Annex S2 and the binding rules over the catalog a tool serves. */
function catalogProblems(cat: Catalog): string[] {
  const out: string[] = []
  defaultProblems(cat, out)
  const tree = cat.tree
  const entries = asList(tree.operations) as JO[]
  const ids = opIds(cat)
  const groupIds = entries.filter((e) => e.kind === "group").map((e) => String(e.operation))
  const treeArgs = (asList(tree.arguments) as JO[]).map((a) => String(a.name))

  // the tree
  if (new Set(entries.map((e) => e.operation)).size !== entries.length) out.push("an operation or group appears twice in the tree")
  if (!ids.includes("schema")) out.push("the tree lists no `schema` operation")
  if (cat.level === "L2" && !ids.includes("skills_show")) out.push("an L2 tree lists no `skills_show` operation")
  if (tree.query === undefined && entries.length === 0) out.push("the tree lists no operation")
  const shapeLabels = asList(tree.pathShape)
  for (const e of entries) {
    const id = String(e.operation)
    const words = id.split("_")
    if (shapeLabels.length && words.length > shapeLabels.length) out.push(`${id} has ${words.length} words, more than pathShape has labels (Annex S2 rule 16)`)
    if (words[0] === "schema" && id !== "schema") out.push(`${id}: the first word schema is reserved for the schema operation`)
    if (words[0] === "skills" && id !== "skills_show" && id !== "skills") out.push(`${id}: the first word skills is reserved for skills_show`)
    if (words.length > 1 && !groupIds.includes(words.slice(0, -1).join("_"))) out.push(`${id}: its group ${words.slice(0, -1).join("_")} is not in the tree (Annex S2 rule 1)`)
    if (e.kind === "group" && entries.indexOf(e) > entries.findIndex((x) => String(x.operation).startsWith(`${id}_`) && x.kind !== "group") && entries.some((x) => String(x.operation).startsWith(`${id}_`)))
      out.push(`group ${id} comes after one of its operations`)
    if (e.kind !== "group" && !cat.ops.has(id)) out.push(`${id} is in the tree and has no operation document`)
    if (e.kind === "group" && !cat.groups.has(id)) out.push(`group ${id} is in the tree and has no group document`)
  }
  for (const [id, g] of cat.groups) {
    const children = entries.filter((e) => String(e.operation).startsWith(`${id}_`) && String(e.operation).split("_").length === id.split("_").length + 1)
    if (!same(g.operations, children)) out.push(`group ${id}: its operations are not the tree entries one word below it`)
    const entry = entries.find((e) => e.operation === id)
    if (entry && entry.summary !== g.summary) out.push(`group ${id}: its summary differs from the tree entry`)
  }
  for (const id of ids) {
    const op = cat.ops.get(id)
    const e = entries.find((x) => x.operation === id) as JO
    if (!op) continue
    if (op.summary !== e.summary || op.effect !== e.effect) out.push(`${id}: the tree entry says another summary or effect than the operation document`)
    if (op.operation !== id) out.push(`${id}: the operation document names ${String(op.operation)}`)
  }
  for (const id of cat.ops.keys()) if (!ids.includes(id)) out.push(`${id} has an operation document and is not in the tree`)

  // the shared arguments
  for (const a of (asList(tree.arguments) as JO[])) argumentProblems(cat, a, `tree argument ${String(a.name)}`, out)
  const used = new Set<string>()

  // every operation
  const types = new Map<string, string>()
  for (const id of ids) {
    const op = cat.ops.get(id)
    const answer = cat.schemas.get(id)
    if (!op) continue
    const where = id
    const args = fullArguments(op, tree)
    const own = (asList(op.arguments) as J[])
    const names = args.map((a) => String(a.name))
    if (new Set(names).size !== names.length) out.push(`${where}: an argument name is given twice (Annex S2 rule 9)`)
    for (const a of own) {
      if (isStr(a)) {
        used.add(a)
        if (!treeArgs.includes(a) && !RESERVED[a]) out.push(`${where}: argument ${a} is neither a shared argument of the tree nor a reserved one (Annex S2 rule 15)`)
        if (a === "fields" && asList(op.outputs).some((o) => isObject(o) && o.fields !== undefined)) out.push(`${where}: fields is implied by an output's fields and is not listed (Annex S2 rule 15)`)
        if (treeArgs.includes(a) && a in RESERVED) out.push(`${where}: ${a} names a shared and a reserved argument`)
      } else if (isObject(a)) {
        if (treeArgs.includes(String(a.name))) out.push(`${where}: argument ${String(a.name)} is given in full and shared (Annex S2 rule 15)`)
        const prev = types.get(String(a.name))
        if (prev !== undefined && prev !== argType(a) && !isObject(a.cli)) out.push(`${where}: argument ${String(a.name)} is ${argType(a)} here and ${prev} in another operation (Annex S1 item 3)`)
        types.set(String(a.name), argType(a))
      }
    }
    for (const a of args) argumentProblems(cat, a, `${where} argument ${String(a.name)}`, out)
    const positions = args.map((a) => (isObject(a.cli) ? a.cli.position : undefined)).filter((p): p is number => typeof p === "number")
    if (positions.length && !same([...positions].sort((x, y) => x - y), positions.map((_, i) => i))) out.push(`${where}: operand positions are not 0, 1, 2, … (CLI binding)`)
    const shorts = args.map((a) => (isObject(a.cli) ? a.cli.short : undefined)).filter(isStr)
    if (new Set(shorts).size !== shorts.length) out.push(`${where}: a short letter is used twice`)

    // effect, idempotency, async
    if (op.effect === "read" && op.idempotency !== undefined) out.push(`${where}: a read operation has no idempotency (Annex S2 rule 6)`)
    if (op.effect !== "read" && op.idempotency === undefined) out.push(`${where}: a ${String(op.effect)} operation declares idempotency (Annex S2 rule 6)`)
    if (op.async !== undefined) {
      const monitor = isObject(op.async) ? String(op.async.monitor) : ""
      const target = cat.ops.get(monitor)
      if (!target) out.push(`${where}: async.monitor ${monitor} is not an operation of the catalog (Annex S2 rule 6)`)
      else {
        if (target.effect !== "read") out.push(`${where}: async.monitor ${monitor} is not a read operation`)
        const monitorNames = fullArguments(target, tree).map((a) => String(a.name))
        if (!monitorNames.includes("wait") || !monitorNames.includes("timeout")) out.push(`${where}: async.monitor ${monitor} offers no wait and timeout`)
      }
      if (op.effect === "read") out.push(`${where}: a read operation does not start work`)
    }
    if (op.effect === "destructive" && !(names.includes("commit") && names.includes("planDigest"))) out.push(`${where}: a destructive operation takes commit and planDigest (core: preview and commit)`)
    if (names.includes("commit") !== names.includes("planDigest")) out.push(`${where}: commit and planDigest come together`)
    if (names.includes("limit") !== names.includes("cursor") && names.includes("cursor")) out.push(`${where}: cursor without limit`)

    // the CLI-only members
    const input = isObject(op.input) ? op.input : {}
    if (input.batch === true) {
      if (cat.binding !== "cli") out.push(`${where}: a batch is a CLI feature; a catalog served by ${cat.binding} has none`)
      if (input.maxItems === undefined) out.push(`${where}: a batch declares input.maxItems`)
      if (op.effect === "destructive") out.push(`${where}: a destructive operation takes no batch`)
    } else if (input.maxItems !== undefined) out.push(`${where}: input.maxItems without input.batch`)
    const outputs = asList(op.outputs).filter(isObject)
    if (outputs.some((o) => o.batch === true) !== (input.batch === true)) out.push(`${where}: an output has batch: true exactly when input.batch is true`)
    if (cat.binding !== "cli" && outputs.some((o) => o.kind === "artifact")) out.push(`${where}: an artifact output is a CLI text-mode fact`)

    // outputs
    const refs = outputs.map((o) => String(o.schemaRef))
    if (new Set(refs).size !== refs.length) out.push(`${where}: two outputs share a schemaRef (Annex S2 rule 2)`)
    const unnamed = outputs.filter((o) => o.when === undefined && o.batch !== true)
    if (unnamed.length > 1) out.push(`${where}: more than one output has neither when nor batch (Annex S2 rule 7)`)
    if (outputs.length > 1 && outputs.some((o) => o.when === undefined && o.batch !== true && o !== unnamed[0])) out.push(`${where}: outputs are not told apart`)
    // errors
    const errors = asList(op.errors).map(String)
    const implied = impliedCodes(op, args)
    for (const code of errors) {
      if (implied.includes(code)) out.push(`${where}: ${code} is implied and not listed (Annex S2 rule 5)`)
      if (!cat.errors.some((e) => e.code === code)) out.push(`${where}: ${code} is not in the error registry`)
    }
    for (const c of asList(op.constraints) as JO[]) {
      const list = [...asList(c.names), ...asList(c.require), ...asList(c.forbid), ...(isObject(c.if) ? [c.if.name] : [])].map(String)
      for (const n of list) if (!names.includes(n)) out.push(`${where}: constraint names ${n}, which is no argument (Annex S2 rule 5)`)
      if (c.code !== undefined && !errors.includes(String(c.code)) && !implied.includes(String(c.code))) out.push(`${where}: constraint code ${String(c.code)} is not in errors`)
      if (isObject(c.if) && Array.isArray(c.if.in)) {
        const target = args.find((a) => a.name === (c.if as JO).name)
        if (target && argType(target) === "boolean") out.push(`${where}: a constraint's in is never on a boolean argument`)
        else if (target) for (const v of c.if.in) { const why = rejection(shapeOf(valueSchema(target)), v); if (why) out.push(`${where}: in value ${JSON.stringify(v)} is not a value of ${String(target.name)} (${why})`) }
      }
    }
    const rels = asList(op.constraints).map((c) => canonical(c))
    if (new Set(rels).size !== rels.length) out.push(`${where}: a relation is stated twice (Annex S2 rule 5)`)
    const validators = asList(op.validators) as JO[]
    for (const v of validators) {
      for (const n of asList(v.arguments)) if (!names.includes(String(n))) out.push(`${where}: validator names ${String(n)}, which is no argument (Annex S2 rule 12)`)
      if (!errors.includes(String(v.code)) && !implied.includes(String(v.code))) out.push(`${where}: validator code ${String(v.code)} is not in errors (Annex S2 rule 12)`)
      const entry = cat.errors.find((e) => e.code === v.code)
      if (entry && entry.refused !== true) out.push(`${where}: validator code ${String(v.code)} is not a refusal (Annex S2 rule 12)`)
    }

    // examples
    for (const [i, ex] of asList(op.examples).entries()) {
      if (!isObject(ex)) continue
      const why = inputProblems(cat, op, ex)
      if (why.length) out.push(`${where}: example ${i}: ${why[0]} (Annex S2 rule 11)`)
    }

    // the schemas answer
    if (!answer) {
      out.push(`${where}: no schemas answer`)
      continue
    }
    schemasProblems(cat, id, op, answer, args, out)
    for (const o of outputs) if (isObject(o.fields)) fieldsProblems(op, o, answer.schemas as JO, `${where} fields`, out)
  }
  for (const name of treeArgs) if (!used.has(name)) out.push(`tree argument ${name} is named by no operation (Annex S2 rule 15)`)
  registryProblems(cat, out)
  return out
}

function schemasProblems(cat: Catalog, id: string, op: JO, answer: JO, args: JO[], out: string[]): void {
  const where = `${id} schemas`
  const schemas = answer.schemas as JO
  if (answer.operation !== id) out.push(`${where}: the answer names ${String(answer.operation)}`)
  const derived = deriveInput(args)
  if (!Object.hasOwn(schemas, "Input")) out.push(`${where}: no Input (Annex S2 rule 3)`)
  else if (!same(schemas.Input, derived)) out.push(`${where}: Input differs from the schema derived from the arguments (Annex S2 rule 3)`)
  const roots = asList(op.outputs).flatMap((o) => (isObject(o) ? [o.schemaRef, o.eventRef] : [])).filter(isStr).map(nameOfRef)
  for (const r of roots) if (!Object.hasOwn(schemas, r)) out.push(`${where}: a ref names ${r}, which the answer does not hold (Annex S2 rule 2)`)
  const reached = reach(schemas, roots)
  for (const name of Object.keys(schemas)) if (name !== "Input" && !reached.has(name)) out.push(`${where}: ${name} is reached by no ref (Annex S2 rule 2)`)
  if (roots.includes("Input")) out.push(`${where}: no ref takes the name Input`)
  const subsetBroken = new Set<string>()
  for (const [name, schema] of Object.entries(schemas)) {
    if (name === "Input") continue
    walkSchemas(schema as J, (node, path) => {
      for (const key of FORBIDDEN) if (key in node) {
        out.push(`${where}: ${name} ${path} uses ${key}, outside the zod-readable subset (Annex S2 rule 18)`)
        subsetBroken.add(name)
      }
    })
  }
  for (const name of Object.keys(schemas)) {
    if (name === "Input" || subsetBroken.has(name)) continue
    try {
      compileUser({ $ref: `#/schemas/${name}` }, schemas)
    } catch (e) {
      out.push(`${where}: ${name} does not compile: ${(e as Error).message} (Annex S2 rule 2)`)
    }
  }
  const validators = asList(op.validators)
  const rejects = asList(answer.rejects)
  if (validators.length !== rejects.length) out.push(`${where}: rejects holds ${rejects.length} lists for ${validators.length} validators (Annex S2 rule 12)`)
  const examples = asList(op.examples).map((e) => canonical(e))
  for (const [i, list] of rejects.entries())
    for (const doc of asList(list as J)) {
      if (!isObject(doc)) continue
      const why = inputProblems(cat, op, doc)
      if (why.length) out.push(`${where}: rejects ${i} holds a document that is not complete: ${why[0]} (Annex S2 rule 12)`)
      if (examples.includes(canonical(doc))) out.push(`${where}: a rejects document is also an example (Annex S2 rule 12)`)
    }
}

/** Annex S2 rule 13 and the presence of the core codes: the error and warning registries. */
function registryProblems(cat: Catalog, out: string[]): void {
  const seen = new Set<string>()
  for (const e of cat.errors) {
    const code = String(e.code)
    if (seen.has(code)) out.push(`registry: ${code} appears twice (Annex S2 rule 13)`)
    seen.add(code)
    if (RETIRED_CODES.includes(code)) out.push(`registry: ${code} is a code name of atip/1 and no atip/2 code (core: errors)`)
    const core = CORE_CODES[code]
    if (core) {
      if (e.refused !== core.refused || e.retryable !== core.retryable) out.push(`registry: ${code} is registered refused ${String(e.refused)}, retryable ${String(e.retryable)}; the core code is refused ${core.refused}, retryable ${core.retryable} (Annex S2 rule 13)`)
    } else {
      const condition = CODE_GRAMMAR.exec(code)?.[2]
      if (!condition) out.push(`registry: code ${code} is neither a core code nor <SUBJECT>_<CONDITION> (Annex S2 rule 13)`)
      else {
        if (e.refused !== !NOT_REFUSALS.includes(condition)) out.push(`registry: ${code} is registered refused ${String(e.refused)}, but its condition ${condition} fixes ${String(!NOT_REFUSALS.includes(condition))} (Annex S2 rule 13)`)
        if (e.retryable !== CONDITION_RETRYABLE.includes(condition) && !NOT_REFUSALS.includes(condition)) out.push(`registry: ${code} is registered retryable ${String(e.retryable)}, but its condition ${condition} fixes ${String(CONDITION_RETRYABLE.includes(condition))} (Annex S2 rule 13)`)
        if (condition === "UNAVAILABLE" && e.retryable !== true) out.push(`registry: ${code} is UNAVAILABLE and so retryable`)
      }
    }
    const reasons = asList(e.reasons).map((r) => (isObject(r) ? String(r.reason) : ""))
    if (new Set(reasons).size !== reasons.length) out.push(`registry: a reason appears twice under ${code} (Annex S2 rule 13)`)
  }
  for (const c of requiredCodes(cat)) if (!seen.has(c)) out.push(`registry: the core code ${c} is not registered`)
  const warns = cat.warnings.map((w) => String(w.code))
  if (new Set(warns).size !== warns.length) out.push("warnings: a code appears twice (Annex S2 rule 13)")
}

// ---- documents: envelopes, steps, hints, streams, batches ----
/** `attempted` is the operation or group id the caller wrote, resolved or not (`""` for none); `operation` is set only when it names an operation. */
type Request = { operation?: string; attempted?: string; arguments: JO; batch?: JO[] }
type Ctx = { cat: Catalog; request?: Request }

/** Why a contract schema rejects `value`; an envelope or a catalog answer is read through the branch its own member selects, so the reason names the member at fault. */
function contractProblem(name: string, value: J): string | undefined {
  const whole = rejection(shape(name), value)
  if (whole === undefined) return undefined
  if (name === "envelope" && isObject(value) && typeof value.ok === "boolean") {
    const branch = rejection(shape(value.ok ? "envelope#success" : "envelope#failure"), value)
    if (branch) return `envelope: ${branch}`
  }
  if (name === "stream-line" && isObject(value) && typeof value.type === "string" && Object.hasOwn(bundled, `stream-line__${value.type}`)) {
    const branch = rejection(shape(`stream-line#${value.type}`), value)
    if (branch) return `stream-line: ${branch}`
  }
  if (name === "catalog" && isObject(value) && isObject(value.data) && typeof value.data.kind === "string" && Object.hasOwn(bundled, `catalog__${value.data.kind}`)) {
    const branch = rejection(shape(`catalog#${value.data.kind}`), value.data)
    if (branch) return `catalog: /data ${branch}`
  }
  return `${name}: ${whole}`
}

/** A step `{operation, arguments}` of `meta.next`: its operation is in the catalog and its arguments are a complete input document of it. */
function stepProblems(cat: Catalog, step: JO, where: string): string[] {
  const op = cat.ops.get(String(step.operation))
  if (!op) return [`${where}: ${String(step.operation)} is not an operation of the catalog`]
  const why = inputProblems(cat, op, isObject(step.arguments) ? step.arguments : {})
  return why.map((w) => `${where}: the arguments do not validate against ${String(step.operation)}: ${w}`)
}

function hintProblems(cat: Catalog, hint: JO, where: string): string[] {
  if (hint.operation === undefined) return []
  const op = cat.ops.get(String(hint.operation))
  if (!op) return [`${where}: the hint's operation ${String(hint.operation)} is not in the catalog`]
  const out: string[] = []
  const args = isObject(hint.arguments) ? hint.arguments : {}
  const missing = asList(hint.missing).map(String)
  const names = fullArguments(op, cat.tree).map((a) => String(a.name))
  for (const m of missing) {
    if (!names.includes(m)) out.push(`${where}: missing names ${m}, which is no argument of ${String(hint.operation)}`)
    if (Object.hasOwn(args, m)) out.push(`${where}: ${m} is both given and missing`)
  }
  out.push(...inputProblems(cat, op, args, missing).map((w) => `${where}: the hint's arguments do not validate against ${String(hint.operation)} once missing is supplied: ${w}`))
  const unfilled = fullArguments(op, cat.tree).filter((a) => a.required === true && !Object.hasOwn(args, String(a.name)) && !missing.includes(String(a.name)))
  for (const a of unfilled) out.push(`${where}: required ${String(a.name)} is neither given nor in missing`)
  return out
}

/** The RFC 6901 pointer of an error resolves in the request's input document (a missing argument names a declared one; a constraint's refusal may name an argument to add, core 12.5.3). */
function fieldProblems(cat: Catalog, error: JO, opId: string | undefined, request: Request | undefined, where: string): string[] {
  if (typeof error.field !== "string") return []
  const field = error.field
  if (error.reason === "WRONG_TOOL") return field === "/operation" ? [] : [`${where}: WRONG_TOOL names the operation member of the tool arguments: field "/operation"`]
  const op = opId ? cat.ops.get(opId) : undefined
  const names = op ? fullArguments(op, cat.tree).map((a) => String(a.name)) : []
  const tokens = pointerTokens(field)
  const frame = ["SYNTAX", "NOT_JSON", "NOT_OBJECT", "EMPTY", "UNREADABLE", "STDIN_TTY", "BATCH_UNSUPPORTED"].includes(String(error.reason))
  if (error.reason === "NOT_OBJECT" && cat.binding === "mcp" && opId !== undefined) return field === "/arguments" ? [] : [`${where}: NOT_OBJECT on an MCP tool call names the arguments member: field "/arguments"`]
  if (field === "" ) return []
  if (frame) return [`${where}: a framing failure names the document as a whole ("")`]
  if (request) {
    const doc: J = request.batch ?? request.arguments
    const index = request.batch ? tokens[0] : undefined
    const inner = request.batch ? tokens.slice(1) : tokens
    const base: JO = request.batch ? ((request.batch[Number(index)] as JO | undefined) ?? {}) : request.arguments
    if (error.reason === "MISSING_ARGUMENT") {
      if (inner.length !== 1 || !names.includes(inner[0]) || Object.hasOwn(base, inner[0])) return [`${where}: field ${field} must name a declared argument the document lacks`]
      return []
    }
    if (!pointerGet(doc, field).found) {
      const addable = inner.length === 1 && names.includes(inner[0]) && op !== undefined && addableArguments(op, fullArguments(op, cat.tree), base, error).includes(inner[0])
      return addable ? [] : [`${where}: field ${field} does not resolve in the input document`]
    }
    return []
  }
  if (error.reason === "UNKNOWN_ARGUMENT") return []
  if (tokens.length && names.length && !names.includes(tokens[0])) return [`${where}: field ${field} names ${tokens[0]}, which is no argument of ${String(opId)}`]
  return []
}

const codeEntry = (cat: Catalog, code: string) => cat.errors.find((e) => e.code === code)

/** Whether a record is covered by the selected paths (Annex F4, simplified): no member outside the kept paths, every kept path present. */
function projectionProblems(out: JO, data: J, fieldsMeta: string[], where: string): string[] {
  const fields = isObject(out.fields) ? out.fields : undefined
  if (!fields) return [`${where}: meta.fields on an operation whose output declares no fields`]
  const allowed = new Set([...asList(fields.paths), ...asList(fields.keep)].map(String))
  const problems: string[] = []
  for (const p of fieldsMeta) if (!allowed.has(p)) problems.push(`${where}: meta.fields lists ${p}, which the output does not declare`)
  for (const k of asList(fields.keep).map(String)) if (!fieldsMeta.includes(k)) problems.push(`${where}: the kept path ${k} is missing from meta.fields`)
  const pointer = String(fields.records)
  const there = pointerGet(data, pointer)
  if (!there.found) return problems
  const records = Array.isArray(there.value) ? there.value : [there.value]
  const tops = new Set(fieldsMeta.map((p) => parsePath(p)?.[0]?.key))
  for (const [i, rec] of records.entries()) {
    if (!isObject(rec)) continue
    for (const key of Object.keys(rec)) if (!tops.has(key)) problems.push(`${where}: record ${i} holds ${key}, which no selected path covers (Annex F4)`)
    for (const p of fieldsMeta) {
      const segs = parsePath(p) ?? []
      let cur: J = rec
      for (const seg of segs) {
        if (cur === null || !isObject(cur)) break
        if (!Object.hasOwn(cur, seg.key)) {
          problems.push(`${where}: record ${i} lacks ${p}`)
          break
        }
        cur = cur[seg.key]
        if (seg.array) break
      }
    }
  }
  return problems
}

/** All the rules over one envelope in the context of its tool's catalog, and of the request it answers when that is known. */
function envelopeProblems(env: JO, ctx: Ctx): string[] {
  const { cat, request } = ctx
  const shapeProblem = contractProblem("envelope", env)
  if (shapeProblem) return [shapeProblem]
  const meta = env.meta as JO
  const out: string[] = []
  if (isObject(env.error) && RETIRED_CODES.includes(String(env.error.code))) return [`error.code ${String(env.error.code)} is a code name of atip/1 and no atip/2 code (core: errors)`]
  const opId = typeof meta.operation === "string" ? meta.operation : undefined
  const op = opId ? cat.ops.get(opId) : undefined
  const error = isObject(env.error) ? env.error : undefined
  if (meta.tool !== cat.tool) out.push(`meta.tool ${String(meta.tool)} is not ${cat.tool}`)
  if (meta.toolVersion !== cat.toolVersion) out.push(`meta.toolVersion ${String(meta.toolVersion)} is not ${cat.toolVersion}`)
  if (opId !== undefined && !op && !(error && error.code === "OPERATION_REQUIRED" && cat.groups.has(opId))) out.push(`meta.operation ${opId} is not an operation of the catalog`)
  const unresolved = ["OPERATION_NOT_FOUND", "OPERATION_REQUIRED", "AUTHENTICATION_REQUIRED", "INPUT_TOO_LARGE", "INTERNAL", "INPUT_INVALID"]
  if (opId === undefined && !(error && unresolved.includes(String(error.code)))) out.push("meta.operation is absent although an operation resolved")
  if (opId !== undefined && opId !== "schema" && error && error.code === "OPERATION_NOT_FOUND") out.push(`OPERATION_NOT_FOUND names no operation, yet meta.operation is ${opId}`)
  if (op && error && error.code === "OPERATION_REQUIRED") out.push(`OPERATION_REQUIRED names a group or nothing, yet meta.operation is the operation ${opId}`)
  if (error && error.code === "AUTHENTICATION_REQUIRED" && opId !== undefined) out.push(`AUTHENTICATION_REQUIRED tells a caller without a credential nothing about the route, yet meta.operation is ${opId} (core 5.6)`)
  if (error && error.code === "OPERATION_REQUIRED") {
    // the route resolved to the group the request named: its id, and none at the bare root (core 5.6)
    const named = request ? request.attempted : groupOf(cat, error.expected)
    if (named !== undefined) {
      const want = cat.groups.has(named) ? named : undefined
      if (opId !== want) out.push(want === undefined ? `OPERATION_REQUIRED at the root names no group, yet meta.operation is ${String(opId)} (core 5.6)` : `OPERATION_REQUIRED names the group ${want}, so meta.operation is ${want}, not ${String(opId)} (core 5.6)`)
    }
  }
  // once the request resolved to an operation, every answer carries it (core 5.6)
  if (request?.operation !== undefined && cat.ops.has(request.operation) && opId !== request.operation)
    out.push(`meta.operation is ${opId ?? "absent"}, but the request resolved to ${request.operation} (core 5.6)`)

  const steps = asList(meta.next) as JO[]
  for (const [i, step] of steps.entries()) {
    out.push(...stepProblems(cat, step, `meta.next[${i}]`))
    if (Object.hasOwn(step, "missing")) out.push(`meta.next[${i}] carries missing: a step with missing is a hint, never a next step`)
  }

  if (error) {
    const code = String(error.code)
    const entry = codeEntry(cat, code)
    if (!entry) out.push(`error.code ${code} is not in the registry`)
    else {
      if (entry.refused !== error.refused) out.push(`error.refused ${String(error.refused)} differs from the registry's ${String(entry.refused)} for ${code}`)
      if (entry.retryable !== error.retryable) out.push(`error.retryable ${String(error.retryable)} differs from the registry's ${String(entry.retryable)} for ${code}`)
      if (error.reason !== undefined && !asList(entry.reasons).some((r) => isObject(r) && r.reason === error.reason)) out.push(`error.reason ${String(error.reason)} is not registered under ${code}`)
    }
    const expectedRefused = isRefusalCode(code)
    if (expectedRefused !== undefined && error.refused !== expectedRefused) out.push(`error.refused ${String(error.refused)} contradicts the condition of ${code} (${expectedRefused ? "a refusal" : "not a refusal"})`)
    if (error.refused === true && env.data !== undefined) out.push("a refusal carries no data")
    if (code === "BATCH_INCOMPLETE" && !(isObject(env.data) && Array.isArray(env.data.items))) out.push("BATCH_INCOMPLETE carries the batch report in data")
    if (code === "OPERATION_NOT_FOUND" || code === "OPERATION_REQUIRED") {
      const known = new Set([...cat.ops.keys(), ...cat.groups.keys(), ...(cat.binding === "mcp" ? MCP_TOOL_NAMES : [])])
      for (const e of asList(error.expected)) if (!known.has(String(e))) out.push(`error.expected lists ${String(e)}, which the catalog does not have`)
      if (code === "OPERATION_REQUIRED" && error.expected === undefined) out.push("OPERATION_REQUIRED carries expected")
      // the ids valid where the caller stopped: the children of the deepest group, or the root entries (core 4.1.2)
      const named = !request ? undefined : request.operation === "schema" && code === "OPERATION_NOT_FOUND" ? (typeof request.arguments.operation === "string" ? request.arguments.operation : undefined) : request.attempted
      if (named !== undefined && error.expected !== undefined) {
        const want = code === "OPERATION_REQUIRED" ? requiredExpected(cat, named) : expectedAt(cat, named)
        if (!same(error.expected, want)) out.push(`error.expected ${JSON.stringify(error.expected)} is not what is valid at ${JSON.stringify(named)}: ${JSON.stringify(want)} (core 4.1.2)`)
      }
    }
    if (error.refused === true && meta.work !== undefined) out.push("a refusal carries no meta.work")
    for (const [i, d] of asList(error.details).entries()) {
      if (!isObject(d)) continue
      const e = codeEntry(cat, String(d.code))
      if (!e) out.push(`error.details[${i}].code ${String(d.code)} is not in the registry`)
      else if (d.reason !== undefined && !asList(e.reasons).some((r) => isObject(r) && r.reason === d.reason)) out.push(`error.details[${i}].reason ${String(d.reason)} is not registered under ${String(d.code)}`)
      if (isObject(d.hint)) out.push(...hintProblems(cat, d.hint, `error.details[${i}].hint`))
      out.push(...fieldProblems(cat, d, opId, request, `error.details[${i}]`))
    }
    // a WRONG_TOOL hint reroutes arguments the tool never read: only its operation is judged (core 11.2, binding-mcp 2.1.3)
    if (isObject(error.hint) && error.reason === "WRONG_TOOL") {
      if (!cat.ops.has(String(error.hint.operation))) out.push(`error.hint: the hint's operation ${String(error.hint.operation)} is not in the catalog`)
    } else if (isObject(error.hint)) out.push(...hintProblems(cat, error.hint, "error.hint"))
    out.push(...fieldProblems(cat, error, opId, request, "error"))
  }

  for (const w of asList(meta.warnings)) if (isObject(w) && !cat.warnings.some((r) => r.code === w.code)) out.push(`warning ${String(w.code)} is not in the warning registry`)

  if (op) {
    out.push(...dataProblems(cat, op, env, request))
    out.push(...previewProblems(op, env, request))
    out.push(...pageProblems(op, env, request))
    out.push(...workProblems(cat, op, env, request))
  }
  return out
}

/** The output `data` follows: the one `meta.output` names, or the operation's only one. */
function outputOf(op: JO, meta: JO): JO | undefined {
  const outs = asList(op.outputs).filter((o): o is JO => isObject(o) && o.batch !== true)
  if (typeof meta.output === "string") return outs.find((o) => nameOfRef(String(o.schemaRef)) === meta.output)
  return outs.length === 1 ? outs[0] : undefined
}

function dataProblems(cat: Catalog, op: JO, env: JO, request: Request | undefined): string[] {
  const meta = env.meta as JO
  const answer = cat.schemas.get(String(meta.operation)) as JO
  const out: string[] = []
  if (env.ok === true && opIsSchema(op)) return out
  const data = env.data
  const isBatch = isObject(data) && Array.isArray(data.items) && asList(op.outputs).some((o) => isObject(o) && o.batch === true)
  if (isBatch) return batchProblems(cat, op, env, request)
  if (env.ok === false && env.data === undefined) return out
  const output = outputOf(op, meta)
  if (!output) {
    if (asList(op.outputs).filter((o) => isObject(o) && o.batch !== true).length > 1) out.push("meta.output names none of the operation's outputs (more than one is declared)")
    else if (meta.output !== undefined) out.push(`meta.output ${String(meta.output)} names none of the operation's outputs`)
    return out
  }
  const schemas = Array.isArray(meta.fields) ? relaxedSchemas(op, answer) : (answer.schemas as JO)
  const why = rejection(namedShape(schemas, nameOfRef(String(output.schemaRef))), data as J)
  if (env.ok === true && why) out.push(`data does not follow ${String(output.schemaRef)}: ${why}`)
  if (env.ok === false && why && !(errorOf(env)?.refused === false)) out.push(`data does not follow ${String(output.schemaRef)}: ${why}`)
  if (Array.isArray(meta.fields)) out.push(...projectionProblems(output, data as J, meta.fields.map(String), "meta.fields"))
  return out
}
const errorOf = (env: JO) => (isObject(env.error) ? env.error : undefined)
const opIsSchema = (op: JO) => op.operation === "schema"

/** Core: preview and commit. */
function previewProblems(op: JO, env: JO, request: Request | undefined): string[] {
  const meta = env.meta as JO
  const out: string[] = []
  const next = asList(meta.next) as JO[]
  const args = request?.arguments
  if (env.ok === true && op.effect === "destructive") {
    const data = isObject(env.data) ? env.data : {}
    if (typeof data.committed !== "boolean") return [`a destructive operation reports data.committed`]
    if (data.committed === false) {
      if (typeof data.planDigest !== "string") out.push("a preview answers data.planDigest")
      if (!Array.isArray(data.effects)) out.push("a preview answers data.effects")
      const step = next[0]
      if (!step) return [...out, "a preview's meta.next leads with the commit step"]
      const a = isObject(step.arguments) ? step.arguments : {}
      if (step.operation !== meta.operation || a.commit !== true || a.planDigest !== data.planDigest) out.push("a preview's meta.next[0] is its operation with commit: true and the planDigest")
      if (args) {
        if (!same(omit(a, ["commit", "planDigest"]), omit(args, ["commit", "planDigest"]))) out.push("a preview's commit step repeats the request's arguments")
        if (given(args, "commit")) out.push("a request with commit is not a preview")
      }
    } else if (args && !given(args, "commit")) out.push("committed: true answers a request without commit")
  }
  if (env.ok === false && isObject(env.error) && env.error.code === "PLAN_STALE") {
    const step = next[0]
    if (!step) out.push("PLAN_STALE's meta.next leads with the preview")
    else {
      const a = isObject(step.arguments) ? step.arguments : {}
      if (step.operation !== meta.operation || Object.hasOwn(a, "commit") || Object.hasOwn(a, "planDigest")) out.push("PLAN_STALE's meta.next[0] is the preview: the operation without commit and planDigest")
      if (args) {
        if (!same(a, omit(args, ["commit", "planDigest"]))) out.push("PLAN_STALE's preview step repeats the request's other arguments")
      }
    }
  }
  return out
}

/** Core: paging. `nextCursor` is present exactly when `meta.next` holds the same step with `cursor`. */
function pageProblems(op: JO, env: JO, request: Request | undefined): string[] {
  const meta = env.meta as JO
  if (!isObject(meta.page)) return []
  const out: string[] = []
  const next = asList(meta.next) as JO[]
  const cursorSteps = next.filter((s) => isObject(s.arguments) && Object.hasOwn(s.arguments, "cursor"))
  const nextCursor = meta.page.nextCursor
  if (typeof nextCursor === "string") {
    const step = cursorSteps.find((s) => s.operation === meta.operation && (s.arguments as JO).cursor === nextCursor)
    if (!step) out.push("meta.page.nextCursor is present, but meta.next holds no step of this operation with that cursor")
    else if (request) {
      const expected = { ...request.arguments, cursor: nextCursor }
      if (!same(step.arguments, expected)) out.push("the next-page step is the request's arguments plus cursor")
    }
  } else if (cursorSteps.length) out.push("meta.next holds a step with cursor, but meta.page has no nextCursor")
  const output = outputOf(op, meta)
  const records = output && isObject(output.fields) ? pointerGet(env.data as J, String(output.fields.records)) : undefined
  if (records?.found && Array.isArray(records.value) && records.value.length !== meta.page.returned) out.push(`meta.page.returned ${String(meta.page.returned)} is not the number of records, ${records.value.length}`)
  return out
}

/** Core: accepted work and its monitor (the table of 5.2.9). */
function workProblems(cat: Catalog, op: JO, env: JO, request: Request | undefined): string[] {
  const meta = env.meta as JO
  const work = isObject(meta.work) ? meta.work : undefined
  const out: string[] = []
  const monitors = [...cat.ops.values()].filter((o) => isObject(o.async)).map((o) => String((o.async as JO).monitor))
  const isMonitor = monitors.includes(String(op.operation))
  const refused = isObject(env.error) && env.error.refused === true
  if (isObject(op.async) && env.ok === true) {
    if (!work || work.state !== "working") out.push("an accepted answer carries meta.work with state working, never done")
    const step = (asList(meta.next) as JO[])[0]
    const a = step && isObject(step.arguments) ? step.arguments : {}
    if (!step || step.operation !== (op.async as JO).monitor || a.wait !== true) out.push("an accepted answer's meta.next[0] is the monitor step with wait: true")
    else if (work) {
      const monitor = cat.ops.get(String((op.async as JO).monitor))
      const required = monitor ? fullArguments(monitor, cat.tree).filter((x) => x.required === true) : []
      if (required.length === 1 && a[String(required[0].name)] !== work.id) out.push("the monitor step names the work id")
    }
  }
  if (isMonitor) {
    if (!refused && !work) out.push("every answer of a monitor carries meta.work")
    if (refused && work) out.push("a refused monitor call carries no meta.work")
    if (work) {
      const waiting = request ? request.arguments.wait === true : undefined
      const code = isObject(env.error) ? String(env.error.code) : undefined
      const condition = code ? conditionOf(code) : undefined
      if (env.ok === true) {
        if (waiting === true && work.state !== "done") out.push("a successful wait ends with state done")
        if (work.state === "done" && env.data === undefined) out.push("a done answer's data is the work's report")
      } else {
        if (work.state === "done") out.push("a failed answer never reports state done")
        if (work.state === "working" && condition !== "TIMEOUT") out.push("a wait that ends with state working is the tool's TIMEOUT code")
        if (condition === "TIMEOUT") {
          if (work.state !== "working") out.push("a TIMEOUT answer keeps state working")
          if (isObject(env.error) && env.error.retryable !== true) out.push("a TIMEOUT is retryable")
          const step = (asList(meta.next) as JO[])[0]
          if (!step || step.operation !== op.operation || !isObject(step.arguments) || step.arguments.wait !== true) out.push("a TIMEOUT's meta.next[0] is the same wait")
        }
        if ((work.state === "failed" || work.state === "cancelled") && condition !== "FAILED" && condition !== "INCOMPLETE") out.push("a wait that ends with failed or cancelled is a FAILED or INCOMPLETE code")
        if (waiting === false && !refused) out.push("a monitor without wait succeeds in every state")
      }
    }
  } else if (work && !isObject(op.async)) out.push("meta.work on an operation that is neither accepted work nor a monitor")
  return out
}

/** CLI batches: the report's shape, order and its relation to the error. */
function batchProblems(cat: Catalog, op: JO, env: JO, request: Request | undefined): string[] {
  const out: string[] = []
  const data = env.data as JO
  const why = rejection(shape("batch-report"), data)
  if (why) return [`batch-report: ${why}`]
  const items = data.items as JO[]
  items.forEach((it, i) => {
    if (it.index !== i) out.push(`item ${i} has index ${String(it.index)}`)
  })
  const rank = (s: unknown) => (s === "written" || s === "unchanged" ? 0 : s === "failed" ? 1 : 2)
  for (let i = 1; i < items.length; i++) if (rank(items[i].status) < rank(items[i - 1].status)) out.push("items are written or unchanged, then at most one failed, then skipped")
  const failed = items.filter((it) => it.status === "failed")
  if (failed.length > 1) out.push("at most one item failed")
  if (request?.batch && items.length !== request.batch.length) out.push(`the report has ${items.length} items for ${request.batch.length} submitted`)
  const single = asList(op.outputs).find((o): o is JO => isObject(o) && o.batch !== true)
  const answer = cat.schemas.get(String(op.operation)) as JO
  for (const it of items) {
    if (isObject(it.error)) {
      const e = codeEntry(cat, String(it.error.code))
      if (!e) out.push(`item ${String(it.index)}: ${String(it.error.code)} is not in the registry`)
      else if (e.refused !== it.error.refused || e.retryable !== it.error.retryable) out.push(`item ${String(it.index)}: refused or retryable differs from the registry`)
      if (it.error.refused === true && it.error.code !== undefined && isRefusalCode(String(it.error.code)) === false) out.push(`item ${String(it.index)}: refused contradicts the condition`)
    }
    if (it.data !== undefined && single) {
      const w = rejection(namedShape(answer.schemas as JO, nameOfRef(String(single.schemaRef))), it.data)
      if (w) out.push(`item ${String(it.index)}: data does not follow ${String(single.schemaRef)}: ${w}`)
    }
  }
  const error = isObject(env.error) ? env.error : undefined
  if (failed.length === 1 && !(error && error.code === "BATCH_INCOMPLETE" && error.field === `/${String(failed[0].index)}` && error.refused === false)) out.push("a failed item means BATCH_INCOMPLETE, refused false, field /<index>")
  if (failed.length === 0 && env.ok === false) out.push("a batch with no failed item is a success")
  if (failed.length === 0 && env.ok === true && items.some((it) => it.status === "skipped")) out.push("a skipped item follows a failed one")
  return out
}

/** A stream (core: streams): `start`, events that follow `eventRef`, `end` with an envelope that agrees with the start line. */
function streamProblems(lines: J[], ctx: Ctx): string[] {
  const { cat } = ctx
  const out: string[] = []
  for (const [i, line] of lines.entries()) {
    const why = contractProblem("stream-line", line)
    if (why) return [`line ${i}: ${why}`]
  }
  const ls = lines as JO[]
  if (ls[0]?.type !== "start") return ["a stream begins with a start line"]
  const endAt = ls.findIndex((l) => l.type === "end")
  if (endAt < 0) return ["a stream without an end line was cut off"]
  if (endAt !== ls.length - 1) return ["no line follows the end line"]
  if (ls.filter((l) => l.type === "start").length !== 1 || ls.filter((l) => l.type === "end").length !== 1) return ["a stream has one start and one end line"]
  const start = ls[0]
  const end = ls.at(-1) as JO
  const result = end.result as JO
  const meta = result.meta as JO
  const op = cat.ops.get(String(start.operation))
  if (!op) return [`start.operation ${String(start.operation)} is not an operation of the catalog`]
  const streams = asList(op.outputs).filter((o): o is JO => isObject(o) && o.kind === "stream")
  if (streams.length === 0) out.push(`${String(start.operation)} declares no stream output`)
  for (const k of ["tool", "toolVersion", "contract", "contractVersion", "schemaVersion"]) if (start[k] !== meta[k]) out.push(`the start line's ${k} ${String(start[k])} differs from the end result's ${String(meta[k])}`)
  if (start.operation !== meta.operation) out.push("the start line's operation differs from the end result's")
  if (start.output !== meta.output) out.push("the start line's output differs from the end result's")
  if (streams.length > 1 && start.output === undefined) out.push("start.output names the stream output when the operation declares more than one output")
  const output = start.output === undefined ? (streams.length === 1 ? streams[0] : undefined) : streams.find((o) => nameOfRef(String(o.schemaRef)) === start.output)
  if (!output) return [...out, `start.output ${String(start.output)} names none of the stream outputs`]
  const answer = cat.schemas.get(String(start.operation)) as JO
  const events = namedShape(answer.schemas as JO, nameOfRef(String(output.eventRef)))
  for (const [i, line] of ls.entries())
    if (line.type === "event") {
      const why = rejection(events, line.data as J)
      if (why) out.push(`line ${i}: event data does not follow ${String(output.eventRef)}: ${why}`)
    }
  out.push(...envelopeProblems(result, ctx))
  return out
}

// ---- the bindings: rendering a step (T9), the CLI argv, the HTTP and MCP framing ----
const CONTROL_ORDER = ["commit", "planDigest", "limit", "cursor", "all", "fields"]
const kebab = (name: string) => name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)
const camel = (name: string) => name.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase())

/** T9: the argv a caller sends for a step: the words of the id, each control argument as a flag, the other arguments as `--input`, then `--json`. */
function renderCli(step: JO): string[] {
  const args = isObject(step.arguments) ? step.arguments : {}
  const argv = String(step.operation).split("_")
  for (const name of CONTROL_ORDER) {
    if (!Object.hasOwn(args, name)) continue
    const v = args[name]
    if (v === true) argv.push(`--${kebab(name)}`)
    else if (v !== false) argv.push(`--${kebab(name)}=${Array.isArray(v) ? v.join(",") : String(v)}`)
  }
  const rest = Object.fromEntries(Object.entries(args).filter(([k]) => !CONTROL_ORDER.includes(k)))
  if (Object.keys(rest).length) argv.push(`--input=${JSON.stringify(rest)}`)
  argv.push("--json")
  return argv
}

type Parsed = { operation?: string; attempted: string; arguments: JO; batch?: JO[]; problems: string[] }
/**
 * The input document a CLI argv gives (CLI binding): the words of the id, flags by their kebab-case names, `-x` shorts,
 * operands by `cli.position`, comma lists, repeated flags, `--input` (merged, a conflict is INPUT_CONFLICT). A flag the operation does not
 * know is kept under its name, so that the tool's refusal can point at it.
 */
function parseArgv(cat: Catalog, argv: string[]): Parsed {
  const words: string[] = []
  let i = 0
  const ids = [...cat.ops.keys(), ...cat.groups.keys()]
  while (i < argv.length && !argv[i].startsWith("-") && ids.some((id) => id === [...words, argv[i]].join("_") || id.startsWith(`${[...words, argv[i]].join("_")}_`))) words.push(argv[i++])
  const id = words.join("_")
  const op = cat.ops.get(id)
  const next = argv[i]
  const result: Parsed = { attempted: !cat.ops.has(id) && next !== undefined && !next.startsWith("-") ? [...words, next].join("_") : id, arguments: {}, problems: [] }
  if (op) result.operation = id
  const args = op ? fullArguments(op, cat.tree) : []
  const byName = new Map(args.map((a) => [String(a.name), a]))
  const byShort = new Map(args.filter((a) => isObject(a.cli) && typeof a.cli.short === "string").map((a) => [String((a.cli as JO).short), a]))
  const operands = args.filter((a) => isObject(a.cli) && typeof a.cli.position === "number").toSorted((a, b) => Number((a.cli as JO).position) - Number((b.cli as JO).position))
  const doc: JO = {}
  let input: J | undefined
  const operandWords: string[] = []
  const put = (a: JO, raw: string | true) => {
    const name = String(a.name)
    const type = argType(a)
    const cli = isObject(a.cli) ? a.cli : {}
    const one = (s: string): J => (type === "integer" || type === "number" ? (Number.isNaN(Number(s)) ? s : Number(s)) : type === "json" ? (JSON.parse(s) as J) : s)
    if (type === "boolean") doc[name] = true
    else if (cli.count === true) doc[name] = Number(doc[name] ?? 0) + 1
    else if (raw !== true) {
      const values = cli.commaList === true ? raw.split(",").map(one) : [one(raw)]
      if (argRepeatable(a)) doc[name] = [...asList(doc[name]), ...values]
      else doc[name] = values[0]
    }
  }
  for (; i < argv.length; i++) {
    const w = argv[i]
    if (w === "--json") continue
    if (w === "--") {
      operandWords.push(...argv.slice(i + 1))
      break
    }
    const long = /^--([a-z][a-z0-9-]*)(?:=(.*))?$/s.exec(w)
    const short = /^-([a-zA-Z]+)$/.exec(w)
    if (long) {
      const name = camel(long[1])
      if (name === "input") {
        const raw = long[2] ?? argv[++i]
        input = JSON.parse(raw) as J
        continue
      }
      const a = byName.get(name)
      if (!a) {
        doc[name] = long[2] ?? true
        continue
      }
      if (argType(a) === "boolean" || (isObject(a.cli) && a.cli.count === true)) put(a, true)
      else put(a, long[2] ?? argv[++i])
      if (name === "fields" && typeof long[2] === "string") doc.fields = long[2].split(",")
    } else if (short) {
      for (const [n, ch] of [...short[1]].entries()) {
        const a = byShort.get(ch)
        if (!a) {
          doc[ch] = true
          continue
        }
        if (argType(a) === "boolean" || (isObject(a.cli) && a.cli.count === true)) put(a, true)
        else put(a, n === short[1].length - 1 ? argv[++i] : short[1].slice(n + 1))
      }
    } else operandWords.push(w)
  }
  const rest = [...operandWords]
  for (const a of operands) {
    if (rest.length === 0) break
    const cli = a.cli as JO
    if (cli.variadic === true) {
      for (const w of rest.splice(0)) put(a, w)
    } else put(a, rest.shift() as string)
  }
  if (rest.length && op) result.problems.push(`unexpected operands ${rest.join(" ")}`)
  const merge = (d: JO) => {
    const out: JO = { ...doc }
    for (const [k, v] of Object.entries(d)) {
      if (Object.hasOwn(doc, k) && !same(doc[k], v)) result.problems.push(`INPUT_CONFLICT: ${k} is given twice with different values`)
      out[k] = v
    }
    return out
  }
  if (Array.isArray(input)) result.batch = input as JO[]
  else if (isObject(input)) result.arguments = merge(input)
  else result.arguments = doc
  return result
}

type Exchange = { scenario?: string; from?: { exchange: number; next?: number; hint?: boolean }; request: JO; response: JO; notifications?: JO[] }
/** An HTTP session's `authentication`: the `Authorization` values the deployment accepts, and the operations that answer without a caller. */
type Authentication = { credentials?: string[]; open?: string[] }
type ExchangeFile = { binding: string; tool: string; title?: string; base?: string; transport?: string; authentication?: Authentication; exchanges: Exchange[] }

/** The T3 status of an envelope, with the headers the status needs. */
function expectedStatus(env: JO, op: JO | undefined): number {
  if (env.ok === true) return op && op.async !== undefined ? 202 : 200
  return statusOf(String((env.error as JO).code))
}

/** The streams of `core/` by scenario: the lines of `stream-*.ndjson`. */
type Reference = {
  cat: Catalog
  envelopes: Map<string, JO>
  streams: Map<string, JO[]>
}

function sseEvents(body: string): { event?: string; data?: string; other: string[] }[] {
  return body
    .split("\n\n")
    .filter((b) => b.length)
    .map((block) => {
      const ev: { event?: string; data?: string; other: string[] } = { other: [] }
      for (const line of block.split("\n")) {
        if (line.startsWith("event: ")) ev.event = line.slice(7)
        else if (line.startsWith("data: ")) ev.data = line.slice(6)
        else ev.other.push(line)
      }
      return ev
    })
}

function renderedStep(file: ExchangeFile, ex: Exchange, all: Exchange[]): J | undefined {
  if (!ex.from) return undefined
  const source = all[ex.from.exchange]
  if (!source) return undefined
  const env = (
    file.binding === "cli" ? (source.response.stdout as J[] | undefined)?.at(-1) : file.binding === "mcp" ? (isObject(source.response.result) ? source.response.result.structuredContent : undefined) : source.response.body
  ) as JO | undefined
  if (!env) return undefined
  const step = ex.from.hint ? ((env.error as JO | undefined)?.hint as JO | undefined) : ((env.meta as JO).next as JO[] | undefined)?.[ex.from.next ?? 0]
  return step
}

/** The rules over one exchange file of a binding (T1 to T11). */
function exchangeProblems(file: ExchangeFile, ref: Reference): string[] {
  const out: string[] = []
  if (!["cli", "http", "mcp"].includes(file.binding)) return [`binding ${file.binding} is none of cli, http, mcp`]
  const stdio = file.binding === "mcp" && file.transport === "stdio"
  const cat = projectCatalog(ref.cat, file.binding, stdio)
  const base = file.base ?? ""
  const argumentsOf = new Map<string, string>()
  let missing401: string | undefined
  file.exchanges.forEach((ex, n) => {
    const where = `exchange ${n}`
    if (ex.scenario && file.binding === "cli" && Array.isArray(ex.request.argv)) {
      // the flag form and `--input` give one answer: exchanges of one scenario ask for the same arguments
      const parsed = parseArgv(cat, ex.request.argv as string[])
      const key = canonical([parsed.operation, parsed.arguments, parsed.batch])
      const first = argumentsOf.get(ex.scenario)
      if (first !== undefined && first !== key) out.push(`${where}: the argv gives other arguments than an earlier exchange with the same answer`)
      argumentsOf.set(ex.scenario, key)
    }
    const problems = file.binding === "cli" ? cliExchange(ex, cat) : file.binding === "http" ? httpExchange(ex, cat, base, file.authentication) : mcpExchange(ex, cat)
    out.push(...problems.map((p) => `${where}: ${p}`))
    const step = renderedStep(file, ex, file.exchanges)
    if (ex.from && !step) out.push(`${where}: from names a step that does not exist`)
    if (step && isObject(step)) {
      const rendered = renderRequest(file, step, base, cat)
      const actual = requestOf(file, ex)
      if (!sameRequest(rendered, actual)) out.push(`${where}: the request is not the rendering of the step it follows (T9): expected ${JSON.stringify(rendered)}`)
    }
    if (ex.scenario) out.push(...scenarioProblems(file, ex, ref, where))
    if (file.binding === "http" && isObject(ex.response.body) && isObject(ex.response.body.error) && ex.response.status === 401 && ex.response.body.error.code === "AUTHENTICATION_REQUIRED" && ex.response.body.error.reason === "MISSING") {
      // the answers of steps 5 and 6 are one answer: a caller without a credential cannot tell which routes exist (HTTP binding 4.3.3)
      const body = clone(ex.response.body) as JO
      for (const k of Object.keys(body.meta as JO)) if (/^x-/.test(k)) delete (body.meta as JO)[k]
      const key = canonical([ex.response.status, ex.response.headers ?? {}, body])
      if (missing401 !== undefined && missing401 !== key) out.push(`${where}: the 401 MISSING answer differs from an earlier one of the session; a caller without a credential could tell which routes exist (HTTP binding 4.3.3)`)
      missing401 ??= key
    }
  })
  return out
}

/** The `WWW-Authenticate` challenge of a 401 (HTTP binding 4.3.4): a Bearer one follows RFC 6750 section 3; another scheme is the deployment's. */
function challengeProblems(value: string | undefined, reason: J | undefined): string[] {
  if (value === undefined) return ["401 carries WWW-Authenticate"]
  const m = /^\s*bearer\b\s*(.*)$/is.exec(value)
  if (!m) return []
  const params = m[1].trim()
  if (params === "") return [`the Bearer challenge ${JSON.stringify(value)} is bare: it carries at least a realm (RFC 6750 3, HTTP binding 4.3.4)`]
  const hasError = /(^|[\s,])error\s*=/i.test(params)
  if (reason === "MISSING" && hasError) return [`the challenge ${JSON.stringify(value)} carries an error attribute although the request presented no credential (RFC 6750 3.1, HTTP binding 4.3.4)`]
  if ((reason === "INVALID" || reason === "EXPIRED") && !/(^|[\s,])error\s*=\s*"invalid_token"/i.test(params)) return [`the challenge ${JSON.stringify(value)} for an invalid or expired credential carries error="invalid_token" (RFC 6750 3.1, HTTP binding 4.3.4)`]
  return []
}

/** Two requests are the same; the members inside a CLI `--input=<json>` word carry no meaning, so that word is compared as parsed JSON. */
function sameRequest(a: J, b: J): boolean {
  if (Array.isArray(a) && Array.isArray(b) && a.every(isStr) && b.every(isStr)) {
    const word = (w: string) => {
      if (!w.startsWith("--input=")) return w
      try {
        return canonical(JSON.parse(w.slice(8)))
      } catch {
        return w
      }
    }
    return a.length === b.length && a.every((w, i) => word(w as string) === word(b[i] as string))
  }
  return same(a, b)
}
function renderRequest(file: ExchangeFile, step: JO, base: string, cat: Catalog): J {
  if (file.binding === "cli") return step.operation === undefined ? [] : renderCli(step)
  if (file.binding === "http") return { method: "POST", path: `${base}/${String(step.operation).split("_").join("/")}`, body: step.arguments ?? {} }
  return { name: cat.ops.get(String(step.operation))?.effect ?? "", arguments: { operation: step.operation, arguments: step.arguments ?? {} } }
}
function requestOf(file: ExchangeFile, ex: Exchange): J {
  const r = ex.request
  if (file.binding === "cli") return r.argv as J
  if (file.binding === "http") return { method: r.method as J, path: r.path as J, body: (r.body ?? {}) as J }
  const p = isObject(r.params) ? r.params : {}
  const a = isObject(p.arguments) ? p.arguments : {}
  return { name: p.name as J, arguments: { operation: a.operation as J, arguments: (a.arguments ?? {}) as J } }
}

/** The envelope of a scenario of core/ equals the one the exchange records, on every binding. */
function scenarioProblems(file: ExchangeFile, ex: Exchange, ref: Reference, where: string): string[] {
  const stream = ref.streams.get(ex.scenario as string)
  const single = ref.envelopes.get(ex.scenario as string)
  if (!stream && !single) return [`${where}: scenario ${String(ex.scenario)} is no document of core/`]
  const r = ex.response
  if (file.binding === "cli") {
    const lines = asList(r.stdout as J)
    if (stream) return same(lines, stream) ? [] : [`${where}: stdout differs from core/${String(ex.scenario)}.ndjson`]
    return same(lines, [single as J]) ? [] : [`${where}: the envelope differs from core/${String(ex.scenario)}.json`]
  }
  if (file.binding === "http") {
    if (stream) {
      const events = sseEvents(String(r.body)).map((e) => (e.data ? (JSON.parse(e.data) as J) : null))
      return same(events, stream) ? [] : [`${where}: the SSE events differ from core/${String(ex.scenario)}.ndjson`]
    }
    return same(r.body, single) ? [] : [`${where}: the envelope differs from core/${String(ex.scenario)}.json`]
  }
  if (stream) {
    const events = stream.filter((l) => l.type === "event").map((l) => JSON.stringify(l.data))
    const messages = (ex.notifications ?? []).map((nt) => (isObject(nt.params) ? nt.params.message : undefined))
    if (messages.length && !same(messages, events)) return [`${where}: the progress messages are not the events of core/${String(ex.scenario)}.ndjson`]
  }
  const body = isObject(r.result) ? r.result.structuredContent : isObject(r.error) ? (r.error as JO).data : undefined
  if (stream) return same(body, (stream.at(-1) as JO).result) ? [] : [`${where}: the result differs from the end line of core/${String(ex.scenario)}.ndjson`]
  return same(body, single) ? [] : [`${where}: the envelope differs from core/${String(ex.scenario)}.json`]
}

/** The `schema` operation answers the catalog's own documents (core: self-description), in the binding's projection. Arguments that break the `schema` operation's own input rules (`schemas` without `operation`) are refused as input before any lookup (core 4.4). */
function schemaAnswerProblems(cat: Catalog, env: JO, args: JO): string[] {
  const schemaOp = cat.ops.get("schema")
  const broken = schemaOp !== undefined && inputProblems(cat, schemaOp, args).length > 0
  const expected = expectedSchemaData(cat, args)
  const meta = env.meta as JO
  if (env.ok === true) {
    if (broken) return [`the schema operation answers although ${JSON.stringify(args)} breaks its input rules`]
    if (!expected.data) return [`the schema operation answers although ${JSON.stringify(args)} names nothing`]
    const out: string[] = []
    if (!same(env.data, expected.data)) out.push("the schema answer differs from the catalog's document")
    if (meta.operation !== "schema" || meta.schemaVersion !== "2.0") out.push("a schema answer has meta.operation schema and meta.schemaVersion 2.0")
    return out
  }
  const code = (env.error as JO).code
  if (broken) {
    const declared = asList(schemaOp?.constraints).some((c) => isObject(c) && c.code === code)
    return code === "INPUT_INVALID" || declared ? [] : [`the schema operation refuses input that breaks its rules with ${String(code)}, expected INPUT_INVALID`]
  }
  if (expected.code !== code) return [`the schema operation refuses with ${String(code)}, expected ${String(expected.code)}`]
  // a registry that holds nothing has nothing to expect: an `expected` is never empty (core 6.6.2)
  const bad = isObject(env.error) && env.error.expected !== undefined && args.warning !== undefined && cat.warnings.length === 0
  return bad ? ["an unknown warning on an empty warning registry carries no expected (core 6.6.2)"] : []
}

function cliExchange(ex: Exchange, cat: Catalog): string[] {
  const out: string[] = []
  const argv = ex.request.argv
  if (!Array.isArray(argv) || !argv.every(isStr)) return ["request.argv is a list of words without the tool name"]
  const parsed = parseArgv(cat, argv)
  out.push(...parsed.problems.filter((p) => !p.startsWith("INPUT_CONFLICT")))
  if (!argv.includes("--json")) out.push("the request has no --json")
  const r = ex.response
  const stdout = asList(r.stdout as J)
  if (typeof r.exit !== "number") return [...out, "the response has an exit status"]
  if (stdout.length === 0) return [...out, "stdout holds at least one document"]
  const ctx: Ctx = { cat, request: { operation: parsed.operation, attempted: parsed.attempted, arguments: parsed.arguments, batch: parsed.batch } }
  const op = parsed.operation ? cat.ops.get(parsed.operation) : undefined
  let env: JO
  const streams = !!op && asList(op.outputs).some((o) => isObject(o) && o.kind === "stream")
  if (stdout.length > 1 && !streams) return [...out, "stdout holds exactly one document unless the operation streams"]
  if (stdout.length > 1 || (isObject(stdout[0]) && stdout[0].type === "start")) {
    out.push(...streamProblems(stdout, ctx))
    env = (stdout.at(-1) as JO).result as JO
    if (!isObject(env)) return out
    if (!op || !asList(op.outputs).some((o) => isObject(o) && o.kind === "stream")) out.push("several stdout lines on an operation without a stream output")
  } else {
    env = stdout[0] as JO
    if (!isObject(env) || typeof env.ok !== "boolean") return [...out, "stdout is one envelope"]
    if (op && asList(op.outputs).some((o) => isObject(o) && o.kind === "stream")) {
      // a refusal before the stream begins is one failure envelope (core: streams)
      if (env.ok === true) out.push("a stream operation's success is a stream")
    }
    if (op && opIsSchema(op)) {
      const shape = contractProblem("catalog", env)
      if (env.ok === true && shape) out.push(shape)
      else if (env.ok === false) out.push(...envelopeProblems(env, ctx))
      out.push(...schemaAnswerProblems(cat, env, parsed.arguments))
    } else out.push(...envelopeProblems(env, ctx))
  }
  const exit = env.ok === true ? 0 : (env.error as JO | undefined)?.refused === true ? 2 : 1
  if (r.exit !== exit) out.push(`exit ${String(r.exit)}, but the outcome is ${exit} (T3)`)
  return out
}

/** One request and response of the HTTP binding: discovery, the order of Table T10 with the session's `authentication` (without it the deployment takes no credential), then the outcome of Table T3. */
function httpExchange(ex: Exchange, cat: Catalog, base: string, auth: Authentication | undefined): string[] {
  const out: string[] = []
  const req = ex.request
  const res = ex.response
  const headers = (h: J | undefined): Record<string, string> => Object.fromEntries(Object.entries(isObject(h) ? h : {}).map(([k, v]) => [k.toLowerCase(), String(v)]))
  const rh = headers(req.headers)
  const sh = headers(res.headers)
  const path = String(req.path)
  // discovery routes take GET and HEAD whatever their query string or body (HTTP binding 5.2.2, T10 step 1)
  const routePath = path.split("?")[0]
  const discovery = routePath === `${base}/openapi.json` || routePath === "/.well-known/api-catalog"
  if ((req.method === "GET" || req.method === "HEAD") && discovery) {
    // T10 steps 4 and 6 on a discovery route (HTTP binding 5.2.2): an invalid credential is refused, and a request without
    // one answers where `schema` does
    if (auth !== undefined) {
      const credential = rh.authorization
      const reasons =
        credential !== undefined && !(auth.credentials ?? []).includes(credential)
          ? ["INVALID", "EXPIRED"]
          : credential === undefined && !(auth.open ?? []).includes("schema")
            ? ["MISSING"]
            : undefined
      if (reasons !== undefined) {
        const error = isObject(res.body) && isObject(res.body.error) ? res.body.error : {}
        if (res.status !== 401 || error.code !== "AUTHENTICATION_REQUIRED" || !reasons.includes(String(error.reason)))
          out.push(`a discovery route answers this request 401 AUTHENTICATION_REQUIRED, reason ${reasons.join(" or ")} (T10 step ${reasons[0] === "MISSING" ? 6 : 4}, HTTP binding 5.2.2)`)
        out.push(...challengeProblems(sh["www-authenticate"], error.reason))
        if (isObject(res.body)) out.push(...envelopeProblems(res.body, { cat }))
        return out
      }
    }
    if (res.status !== 200) out.push("discovery answers 200")
    if (req.method === "HEAD") {
      if (res.body !== undefined) out.push("HEAD answers the headers of GET and no body (RFC 9110 9.3.2)")
      if (!sh["content-type"]?.startsWith("application/")) out.push("a discovery route has an application/ content type")
    } else if (routePath.endsWith("openapi.json")) {
      if (!same(res.body, deriveOpenApi(cat))) out.push("openapi.json differs from the document derived from the catalog (core: self-description)")
      if (!sh["content-type"]?.startsWith("application/")) out.push("openapi.json has an application/ content type")
    } else {
      const link = isObject(res.body) && Array.isArray(res.body.linkset) ? (res.body.linkset[0] as JO) : undefined
      const sd = link && Array.isArray(link["service-desc"]) ? (link["service-desc"][0] as JO) : undefined
      if (!sd || !String(sd.href).endsWith(`${base}/openapi.json`)) out.push("the api-catalog links the service-desc openapi.json (RFC 9727)")
    }
    return out
  }
  // a path outside the base names no operation and no group: it is judged as an unknown route (T10 step 5)
  const outside = !path.startsWith(`${base}/`) && path !== base
  const [route, query] = (outside ? path : path.slice(base.length)).split("?")
  const id = route.split("/").filter(Boolean).join("_")
  const op = outside ? undefined : cat.ops.get(id)
  const body = res.body
  const isSse = typeof body === "string"
  const ctx = (arguments_: JO): Ctx => ({ cat, request: { operation: op ? id : undefined, attempted: outside ? "~" : id, arguments: arguments_ } })
  const args: JO = isObject(req.body) ? req.body : {}
  // the response, then the status it must have
  let env: JO | undefined
  let streamLines: J[] | undefined
  if (isSse) {
    const events = sseEvents(body)
    for (const e of events) {
      if (e.other.length) out.push(`an SSE event has fields other than event and data: ${e.other.join(" | ")}`)
      if (e.data === undefined || e.event === undefined) {
        out.push("every SSE event has event: and data:")
        continue
      }
      if (!isCompact(e.data)) out.push("an SSE event's data is compact JSON")
      const line = JSON.parse(e.data) as JO
      if (line.type !== e.event) out.push(`event: ${e.event} is not the line's type ${String(line.type)}`)
    }
    streamLines = events.filter((e) => e.data !== undefined).map((e) => JSON.parse(e.data as string) as J)
    out.push(...streamProblems(streamLines, ctx(args)))
    env = (streamLines.at(-1) as JO | undefined)?.result as JO | undefined
    if (res.status !== 200) out.push("a stream answers 200; the end event decides the outcome")
    if (sh["content-type"] !== "text/event-stream") out.push("a stream has Content-Type text/event-stream")
    return out
  }
  if (!isObject(body) || typeof body.ok !== "boolean") return ["the response body is one envelope"]
  env = body
  const err = errorOf(env)
  // Table T10, in its order: the first step that fails answers
  const unresolvedMeta = (code: string, resolved: boolean) => {
    // `meta.operation` and `meta.schemaVersion` follow the route (core 5.6, 5.8, T10 4.3.1)
    const meta = env.meta as JO
    const problems: string[] = []
    if (resolved && meta.operation !== id) problems.push(`${code}: the route resolved to ${id}, so every answer carries meta.operation ${id} (core 5.6)`)
    if (!resolved && meta.operation !== undefined && code !== "OPERATION_REQUIRED") problems.push(`${code} is answered before the route resolves: no meta.operation (core 5.6)`)
    const version = resolved && op ? (opIsSchema(op) ? "2.0" : String((asList(op.outputs).find((o) => isObject(o) && o.batch !== true) as JO | undefined)?.schemaVersion ?? "1.0")) : "1.0"
    if (meta.schemaVersion !== version) problems.push(`${code}: meta.schemaVersion is ${String(meta.schemaVersion)}, the version of the output the request would have produced is ${version} (core 5.8)`)
    return problems
  }
  const credential = rh.authorization
  const caller = credential !== undefined && (auth?.credentials ?? []).includes(credential)
  const open = (opId: string) => (auth?.open ?? []).includes(opId)
  const requiresCaller = auth !== undefined && [...cat.ops.keys()].some((opId) => !open(opId))
  // a request has a body when it declares a length above 0 or any Transfer-Encoding (HTTP binding 2.2.2)
  const bytes = typeof req.body === "string" ? new TextEncoder().encode(req.body).length : Object.hasOwn(req, "body") ? new TextEncoder().encode(JSON.stringify(req.body)).length : 0
  const hasBody = bytes > 0 || rh["transfer-encoding"] !== undefined
  const length = bytes
  const maxBytes = op && isObject(op.input) && typeof op.input.maxBytes === "number" ? op.input.maxBytes : Infinity
  const media = rh["content-type"]?.split(";")[0]?.trim().toLowerCase()
  let expected: number | undefined
  let wantCode = "INPUT_INVALID"
  let wantReasons: string[] = ["SYNTAX"]
  let resolved = false
  if (req.method !== "POST" || discovery) expected = 405
  else if (hasBody && media !== "application/json") expected = 415
  else if (query !== undefined) expected = 400
  else if (auth !== undefined && credential !== undefined && !caller) [expected, wantCode, wantReasons] = [401, "AUTHENTICATION_REQUIRED", ["INVALID", "EXPIRED"]]
  else if (!op && !caller && requiresCaller) [expected, wantCode, wantReasons] = [401, "AUTHENTICATION_REQUIRED", ["MISSING"]]
  else if (!op && !outside && (id === "" || cat.groups.has(id))) [expected, wantCode, wantReasons] = [400, "OPERATION_REQUIRED", []]
  else if (!op) [expected, wantCode, wantReasons] = [404, "OPERATION_NOT_FOUND", []]
  else if (auth !== undefined && !caller && !open(id)) [expected, wantCode, wantReasons] = [401, "AUTHENTICATION_REQUIRED", ["MISSING"]]
  else if (length > maxBytes) [expected, wantCode, wantReasons, resolved] = [413, "INPUT_TOO_LARGE", ["TOO_MANY_BYTES"], true]
  else if (typeof req.body === "string" && req.body.length > 0) [expected, wantReasons, resolved] = [400, ["NOT_JSON"], true]
  else if (Object.hasOwn(req, "body") && typeof req.body !== "string" && !isObject(req.body)) [expected, wantReasons, resolved] = [400, ["NOT_OBJECT"], true]
  if (expected !== undefined) {
    if (!err) return [...out, "a request that cannot be answered gets a failure envelope"]
    if (err.code !== wantCode) out.push(`the failure of T10 ${expected} is ${wantCode}, not ${String(err.code)} (the first step that fails answers)`)
    const reasonOk = err.reason === undefined ? wantReasons.length === 0 : wantReasons.includes(String(err.reason))
    if (!reasonOk) out.push(`the failure of T10 ${expected} has reason ${wantReasons.length ? wantReasons.join(" or ") : "undefined"}, not ${String(err.reason)}`)
    if ((wantCode === "INPUT_INVALID" || wantCode === "INPUT_TOO_LARGE") && err.field !== "") out.push(`a framing failure names the document as a whole: field "" (T10), not ${JSON.stringify(err.field)}`)
    out.push(...envelopeProblems(env, { cat, request: { operation: resolved ? id : undefined, attempted: outside ? "~" : id, arguments: {} } }))
    out.push(...unresolvedMeta(wantCode, resolved))
    if (res.status !== expected) out.push(`status ${String(res.status)}, expected ${expected} (T1, T10)`)
    const allow = discovery ? "GET, HEAD" : "POST"
    if (expected === 405 && sh.allow !== allow) out.push(`405 carries Allow: ${allow}`)
    if (expected === 401) out.push(...challengeProblems(sh["www-authenticate"], err.reason))
    if (expected === 401 && err.reason === "MISSING") for (const m of ["hint", "field", "expected"]) if (Object.hasOwn(err, m)) out.push(`a 401 MISSING tells a caller without a credential nothing: no error.${m} (HTTP binding 4.3.3)`)
    if (sh["content-type"] !== "application/json") out.push("the response has Content-Type application/json")
    return out
  }
  if (err?.code === "AUTHENTICATION_REQUIRED" && auth !== undefined && (caller || (credential === undefined && open(id))))
    out.push(`${id} answers this request without a caller or has one: AUTHENTICATION_REQUIRED is not its answer (T10 steps 4 to 6)`)
  if (op && opIsSchema(op)) {
    if (env.ok === true) {
      const shapeP = contractProblem("catalog", env)
      if (shapeP) out.push(shapeP)
    } else out.push(...envelopeProblems(env, ctx(args)))
    out.push(...schemaAnswerProblems(cat, env, args))
  } else out.push(...envelopeProblems(env, ctx(args)))
  const status = expectedStatus(env, op)
  if (res.status !== status) out.push(`status ${String(res.status)}, but the outcome is ${status} (T3)`)
  if (status === 401 && !sh["www-authenticate"]) out.push("401 carries WWW-Authenticate")
  if (sh["content-type"] !== "application/json") out.push("the response has Content-Type application/json")
  if (op && asList(op.outputs).some((o) => isObject(o) && o.kind === "stream") && env.ok === true) out.push("a stream operation's success is text/event-stream")
  if (req.method === "POST" && rh["content-type"] === "application/json" && req.body === undefined && !same(args, {})) out.push("an empty body is {}")
  return out
}

function mcpExchange(ex: Exchange, cat: Catalog): string[] {
  const out: string[] = []
  const req = ex.request
  const res = ex.response
  const notes = ex.notifications ?? []
  if (req.jsonrpc !== "2.0" || res.jsonrpc !== "2.0" || req.id !== res.id) out.push("a JSON-RPC request and its response share the id")
  const params = isObject(req.params) ? req.params : {}
  // the protocol fields of every request, before anything the binding defines (binding-mcp 2.3): MCP 2026-07-28 alone
  const protocol = isObject(params._meta) ? params._meta : {}
  const version = protocol["io.modelcontextprotocol/protocolVersion"]
  const rpcError = isObject(res.error) ? res.error : undefined
  if (typeof version !== "string" || !isObject(protocol["io.modelcontextprotocol/clientCapabilities"])) {
    if (rpcError?.code !== -32602 || res.result !== undefined)
      out.push("a request without the protocol fields of MCP 2026-07-28 in _meta (an initialize among them) is the JSON-RPC error -32602, never a result (binding-mcp 2.3.1)")
    return out
  }
  if (version !== MCP_REVISION) {
    if (rpcError?.code !== -32022 || res.result !== undefined) out.push(`a request of revision ${version} is the JSON-RPC error -32022, never a result (binding-mcp 2.3.2)`)
    else if (!isObject(rpcError.data) || !same(rpcError.data.supported, [MCP_REVISION]) || rpcError.data.requested !== version)
      out.push(`the -32022 error carries data {supported: ["${MCP_REVISION}"], requested: "${version}"}`)
    return out
  }
  if (isObject(res.result) && res.result.resultType !== "complete") out.push('every result has resultType "complete" (binding-mcp 3.1, 2.2.4)')
  if (req.method === "server/discover") {
    if (!isObject(res.result)) return [...out, "server/discover answers a result (binding-mcp 5.1.4)"]
    const found = res.result
    if (!same(found.supportedVersions, [MCP_REVISION])) out.push(`server/discover names the one supported version ${MCP_REVISION}`)
    if (!isObject(found.capabilities) || !isObject(found.capabilities.tools)) out.push("server/discover declares the tools capability")
    if (found.cacheScope !== "public" || !Number.isInteger(found.ttlMs) || (found.ttlMs as number) < 0) out.push("server/discover has cacheScope public and an integer ttlMs of at least 0")
    const first = String(found.instructions ?? "").split("\n")[0] ?? ""
    if (!first.includes("`read`") || !first.includes('{"operation":"schema"}') || (cat.level === "L2" && !first.includes("skills_show")))
      out.push('the first line of the server instructions points at read {"operation":"schema"} (and names skills_show at L2)')
    return out
  }
  if (req.method === "tools/list") {
    if (!isObject(res.result)) return [...out, "tools/list answers a result: the server takes no initialize first (binding-mcp 2.3)"]
    if (!same(res.result.tools, MCP_TOOLS)) out.push("tools/list is the fixed list of three umbrella tools, read, write, destructive, in that order (MCP binding 5.2)")
    if (Object.hasOwn(res.result, "nextCursor")) out.push("tools/list has no nextCursor")
    if (res.result.ttlMs !== 86_400_000 || res.result.cacheScope !== "public") out.push("tools/list has the fixed caching hints ttlMs 86400000 and cacheScope public (binding-mcp 5.2.1)")
    return out
  }
  if (req.method !== "tools/call") {
    if (rpcError?.code !== -32601) out.push(`method ${String(req.method)} is none of server/discover, tools/list, tools/call: the JSON-RPC error -32601 (binding-mcp 2.3.3)`)
    return out
  }
  const tool = String(params.name)
  const token = isObject(params._meta) ? params._meta.progressToken : undefined
  if (!MCP_TOOL_NAMES.includes(tool)) {
    const err = isObject(res.error) ? res.error : undefined
    if (!err || err.code !== -32602) return [...out, "an unknown MCP tool name is the JSON-RPC error -32602 (T1)"]
    const env = err.data as JO
    if (!isObject(env)) return [...out, "the -32602 error carries the failure envelope as data"]
    if (!isObject(env.error) || env.error.code !== "OPERATION_NOT_FOUND") out.push("an unknown MCP tool name is OPERATION_NOT_FOUND")
    else if (!same(env.error.expected, MCP_TOOL_NAMES)) out.push("expected lists the three tool names")
    out.push(...envelopeProblems(env, { cat }))
    if (isObject(res.result)) out.push("an unknown MCP tool name has no result")
    return out
  }
  if (!isObject(res.result)) return [...out, "a call of an umbrella tool answers a result"]
  const result = res.result
  const sc = result.structuredContent as JO
  const content = asList(result.content)
  if (!isObject(sc)) return [...out, "structuredContent is the envelope"]
  if (content.length !== 1 || !isObject(content[0]) || content[0].type !== "text") out.push("content is one text block")
  else {
    const text = String((content[0] as JO).text)
    if (!same(JSON.parse(text), sc)) out.push("the text block mirrors structuredContent")
    if (!isCompact(text)) out.push("the text block holds compact JSON")
  }
  if (result.isError !== (sc.ok === false)) out.push("isError is true exactly when ok is false (T3)")
  const toolArguments = isObject(params.arguments) ? params.arguments : {}
  const operation = toolArguments.operation
  const err = isObject(sc.error) ? sc.error : undefined
  const op = typeof operation === "string" ? cat.ops.get(operation) : undefined
  const fail = (code: string, reason?: string) => {
    if (!err || err.code !== code || err.reason !== reason) out.push(`the call is refused with ${code}${reason ? ` reason ${reason}` : ""}`)
    out.push(...envelopeProblems(sc, { cat, request: typeof operation === "string" ? { attempted: operation, arguments: {} } : undefined }))
    return out
  }
  if (typeof operation !== "string") return fail("INPUT_INVALID", operation === undefined ? "MISSING_ARGUMENT" : "INVALID_VALUE")
  if (!op) return fail(cat.groups.has(operation) ? "OPERATION_REQUIRED" : "OPERATION_NOT_FOUND")
  const inner = isObject(toolArguments.arguments) ? toolArguments.arguments : {}
  const notObject = toolArguments.arguments !== undefined && !isObject(toolArguments.arguments)
  if (op.effect !== tool) {
    // the tool of another effect (MCP binding 2.1.3): refused, and the hint renders through the right tool
    const hint = err && isObject(err.hint) ? err.hint : undefined
    if (!err || err.code !== "INPUT_INVALID" || err.reason !== "WRONG_TOOL" || err.refused !== true) out.push(`${operation} has effect ${String(op.effect)}: through ${tool} it is INPUT_INVALID, reason WRONG_TOOL, refused`)
    if (!hint || hint.operation !== operation || !same(hint.arguments ?? {}, inner) || hint.missing !== undefined) out.push("the WRONG_TOOL hint is the same step: the operation with the arguments given")
    out.push(...envelopeProblems(sc, { cat, request: { operation, arguments: inner } }))
    return out
  }
  if (err && err.reason === "WRONG_TOOL") out.push("WRONG_TOOL for an operation called through the tool of its effect")
  // the size, once the operation resolved and before the input document is read (binding-mcp 2.1.2 step 5)
  const bytes = new TextEncoder().encode(JSON.stringify(toolArguments.arguments ?? {})).length
  const maxBytes = isObject(op.input) && typeof op.input.maxBytes === "number" ? op.input.maxBytes : Infinity
  if (bytes > maxBytes) {
    if (!err || err.code !== "INPUT_TOO_LARGE" || err.reason !== "TOO_MANY_BYTES" || err.field !== "") out.push(`arguments of ${bytes} bytes, over input.maxBytes ${maxBytes}, is INPUT_TOO_LARGE, reason TOO_MANY_BYTES, field ""`)
    out.push(...envelopeProblems(sc, { cat, request: { operation: String(operation), arguments: {} } }))
    return out
  }
  if (notObject) {
    // `arguments` present and not an object (MCP binding 2.2.1): the whole call is refused, `received` the value unless it is null
    const given = toolArguments.arguments
    if (!err || err.code !== "INPUT_INVALID" || err.reason !== "NOT_OBJECT" || err.refused !== true) out.push("an `arguments` that is not an object is INPUT_INVALID, reason NOT_OBJECT, refused")
    else if (given === null ? err.received !== undefined : !same(err.received, given)) out.push("NOT_OBJECT carries received, the value given, unless it is null")
    if (err && err.field !== "/arguments") out.push('NOT_OBJECT on an MCP tool call names the arguments member: field "/arguments"')
    out.push(...envelopeProblems(sc, { cat, request: { operation: String(operation), arguments: {} } }))
    return out
  }
  const ctx: Ctx = { cat, request: { operation, attempted: operation, arguments: inner } }
  if (opIsSchema(op)) {
    if (sc.ok === true) {
      const shapeP = contractProblem("catalog", sc)
      if (shapeP) out.push(shapeP)
    } else out.push(...envelopeProblems(sc, ctx))
    out.push(...schemaAnswerProblems(cat, sc, inner))
  } else out.push(...envelopeProblems(sc, ctx))
  const isStream = asList(op.outputs).some((o) => isObject(o) && o.kind === "stream")
  if (notes.length && token === undefined) out.push("progress notifications without a progressToken")
  if (token !== undefined && isStream) {
    notes.forEach((nt, i) => {
      const p = isObject(nt.params) ? nt.params : {}
      if (nt.method !== "notifications/progress" || p.progressToken !== token) out.push(`notification ${i} is notifications/progress for the caller's token`)
      if (p.progress !== i + 1) out.push(`notification ${i}: progress is the event count, ${i + 1}`)
      if (typeof p.message !== "string" || !isCompact(p.message)) out.push(`notification ${i}: message is the event's data as compact JSON`)
    })
  }
  // a monitor's wait MAY report progress with the caller's token, never going back (binding-mcp 7.1)
  const waits = inner.wait === true && [...cat.ops.values()].some((other) => isObject(other.async) && other.async.monitor === operation)
  if (waits && token !== undefined) {
    let last = 0
    notes.forEach((nt, i) => {
      const p = isObject(nt.params) ? nt.params : {}
      const progress = typeof p.progress === "number" ? p.progress : -1
      if (p.progressToken !== token || progress < last) out.push(`notification ${i} of a wait carries the caller's token and a progress that does not go back`)
      last = progress
    })
  } else if (!isStream && notes.length) out.push("progress notifications on an operation that neither streams nor waits")
  return out
}

// ---- the examples ----
const EXAMPLES = join(repo, "examples")
const readLines = (path: string): J[] => readFileSync(path, "utf8").split("\n").filter((l) => l.length).map((l) => JSON.parse(l) as J)
const files = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter((f) => /\.(nd)?json$/.test(f)).toSorted() : [])
const SCHEMA_FILE = /^schema-(tree|group|operation|schemas|errors|error|warnings|warning)-([a-z][a-z0-9-]*)(?:\.([^.]+?))?(?:\.[a-z-]+)?(?:--.*)?\.json$/
const INPUT_FILE = /^(?:cli-)?input-([a-z][a-z0-9-]*)\.([a-z][a-z0-9_-]*)\.[^.]+\.json$/
/** The tool the catalog of core/ describes. A `schema-*` answer of another tool (such as an empty warning registry) stands alone: it is judged by shape, not against this catalog. */
const REFERENCE_TOOL = "acme"
const isForeign = (name: string) => SCHEMA_FILE.exec(name)?.[2] !== REFERENCE_TOOL

/** The catalog of the reference tool, from the valid `schema-*` answers of core/. */
function loadCatalog(docs: Iterable<[string, JO]>): Catalog {
  const cat: Catalog = { tool: "", toolVersion: "", binding: "cli", level: "L1", stdio: false, tree: {}, groups: new Map(), ops: new Map(), schemas: new Map(), errors: [], warnings: [] }
  for (const [name, env] of docs) {
    const m = SCHEMA_FILE.exec(name)
    const data = env.data as JO
    const meta = env.meta as JO
    if (!m || !isObject(data)) continue
    cat.tool = String(meta.tool)
    cat.toolVersion = String(meta.toolVersion)
    if (data.kind === "tree" && data.query === undefined) {
      cat.tree = data
      cat.binding = String(data.binding)
      cat.level = String(data.level)
    }
    if (data.kind === "group") cat.groups.set(String(data.operation), data)
    if (data.kind === "operation") cat.ops.set(String(data.operation), data)
    if (data.kind === "schemas") cat.schemas.set(String(data.operation), data)
    if (data.kind === "errors") cat.errors = asList(data.errors) as JO[]
    if (data.kind === "warnings") cat.warnings = asList(data.warnings) as JO[]
  }
  return cat
}

/** A catalog with one answer of core/ replaced by an invalid example's. */
function substitute(cat: Catalog, env: JO): Catalog {
  const next = { ...cat, groups: new Map(cat.groups), ops: new Map(cat.ops), schemas: new Map(cat.schemas) }
  const data = env.data as JO
  if (data.kind === "tree") next.tree = data
  if (data.kind === "group") next.groups.set(String(data.operation), data)
  if (data.kind === "operation") {
    next.ops.set(String(data.operation), data)
    // the derived Input follows the document, so that an invalid document is judged by its own rules, not by a stale schemas answer
    const answer = next.schemas.get(String(data.operation))
    if (answer) next.schemas.set(String(data.operation), { ...answer, schemas: { ...(answer.schemas as JO), Input: deriveInput(fullArguments(data, next.tree)) } })
  }
  if (data.kind === "schemas") next.schemas.set(String(data.operation), data)
  if (data.kind === "errors") next.errors = asList(data.errors) as JO[]
  if (data.kind === "warnings") next.warnings = asList(data.warnings) as JO[]
  return next
}

/** A `schema-error-*` and `schema-warning-*` answer is the registry's entry. */
function entryProblems(cat: Catalog, data: JO): string[] {
  if (data.kind === "error") return cat.errors.some((e) => same(e, data.error)) ? [] : ["the entry is not the registry's"]
  if (data.kind === "warning") return cat.warnings.some((e) => same(e, data.warning)) ? [] : ["the entry is not the warning registry's"]
  return []
}

function checkCoreFile(dir: string, name: string, cat: Catalog, invalid: boolean): string[] {
  const path = join(dir, name)
  if (name.endsWith(".ndjson")) {
    const text = readFileSync(path, "utf8")
    const lines = text.split("\n").filter((l) => l.length)
    if (!lines.every(isCompact)) return ["a stream line holds white space outside strings (every document is compact)"]
    return streamProblems(lines.map((l) => JSON.parse(l) as J), { cat })
  }
  const text = readFileSync(path, "utf8")
  const doc = JSON.parse(text) as J
  if (name.startsWith("input-")) {
    const m = INPUT_FILE.exec(name)
    const op = m ? cat.ops.get(m[2]) : undefined
    if (!op || !isObject(doc)) return [`${name} names no operation of the catalog`]
    return inputProblems(cat, op, doc)
  }
  if (!isObject(doc)) return ["a document is an object"]
  if (!isCompact(text.trimEnd())) return ["the document holds white space outside strings (every document is compact)"]
  if (name.startsWith("schema-") && isForeign(name)) {
    const shapeProblem = contractProblem("catalog", doc)
    const tool = SCHEMA_FILE.exec(name)?.[2]
    if (shapeProblem) return [shapeProblem]
    return (doc.meta as JO).tool === tool ? [] : [`meta.tool is not ${String(tool)}, the tool the file name gives`]
  }
  if (name.startsWith("schema-")) {
    const shapeProblem = contractProblem("catalog", doc)
    if (shapeProblem) return [shapeProblem]
    const data = doc.data as JO
    const problems = entryProblems(cat, data)
    if ((doc.meta as JO).schemaVersion !== "2.0") problems.push(`a schema answer's schemaVersion is its contract minor 2.0, not ${String((doc.meta as JO).schemaVersion)}`)
    if (data.kind === "tree" && data.query !== undefined) {
      const known = new Set(opIds(cat))
      for (const e of asList(data.operations)) if (isObject(e) && !known.has(String(e.operation))) problems.push(`the search answer lists ${String(e.operation)}, which the catalog lacks`)
    } else if (invalid) problems.push(...catalogProblems(substitute(cat, doc)))
    return problems
  }
  return envelopeProblems(doc, { cat })
}

function checkExchangeFile(dir: string, name: string, cat: Catalog, ref: Reference): string[] {
  const doc = readJson(join(dir, name))
  if (name.startsWith("input-")) {
    const m = INPUT_FILE.exec(name)
    const op = m ? cat.ops.get(m[2]) : undefined
    const why = contractProblem("cli-input", doc)
    if (why) return [why]
    if (!op) return [`${name} names no operation of the catalog`]
    const docs = Array.isArray(doc) ? doc : [doc]
    const input = isObject(op.input) ? op.input : {}
    if (Array.isArray(doc) && input.batch !== true) return [`${String(op.operation)} accepts no batch`]
    if (Array.isArray(doc) && input.maxItems !== undefined && doc.length > Number(input.maxItems)) return ["a batch has more items than input.maxItems"]
    // the control arguments are flags: the document's own members must still be a complete input once the caller adds them
    return docs.flatMap((d, i) => inputProblems(cat, op, d as JO).map((p) => `item ${i}: ${p}`))
  }
  const shapeOk = isObject(doc) && Array.isArray(doc.exchanges) && typeof doc.binding === "string"
  if (!shapeOk) return ["an exchange file has binding, tool and exchanges"]
  return exchangeProblems(doc as unknown as ExchangeFile, ref)
}

let passed = 0
let failed = 0
function report(rel: string, mustPass: boolean, problems: string[]) {
  const ok = mustPass === (problems.length === 0)
  if (ok) passed++
  else failed++
  if (mustPass) console.log(`${ok ? "ok  " : "FAIL"}  ${rel}${problems.map((p) => `\n      ${p}`).join("")}`)
  else console.log(`${ok ? "ok  " : "FAIL"}  ${rel.padEnd(78)} ${ok ? `rejected: ${problems[0]}` : "accepted, but it must be rejected"}`)
}

function main() {
  report("schema (the contract schemas stay in the subset zod reads, refs resolve)", true, contractProblems)
  const names = [...loaded.values()].map((l) => l.stem)
  for (const n of names) {
    try {
      shape(n)
    } catch (e) {
      report(`schema/${n}.schema.json compiles with zod`, true, [(e as Error).message])
    }
  }
  const coreDir = join(EXAMPLES, "core")
  const docs = new Map<string, JO>()
  for (const f of files(coreDir)) if (f.startsWith("schema-") && f.endsWith(".json") && !isForeign(f)) docs.set(f, readJson(join(coreDir, f)) as JO)
  const cat = loadCatalog(docs)
  const envelopes = new Map<string, JO>()
  const streams = new Map<string, J[]>()
  for (const f of files(coreDir)) {
    if (f.endsWith(".ndjson")) streams.set(f.replace(/\.ndjson$/, ""), readLines(join(coreDir, f)))
    else if (!f.startsWith("input-")) envelopes.set(f.replace(/\.json$/, ""), readJson(join(coreDir, f)) as JO)
  }
  const ref: Reference = { cat, envelopes, streams: streams as Map<string, JO[]> }
  report("core/ the reference catalog of acme (Annex S2, the registries)", true, catalogProblems(cat))
  for (const [bindingName, stdio] of [["http", false], ["mcp", true]] as const) {
    const projected = projectCatalog(cat, bindingName, stdio)
    report(`the ${bindingName} catalog projected from it (no cli, no batch${stdio ? "" : ", no path argument"}; Annex S2 rule 17)`, true, catalogProblems(projected))
  }
  for (const f of files(coreDir)) report(`core/${f}`, true, checkCoreFile(coreDir, f, cat, false))
  for (const f of files(join(coreDir, "invalid"))) report(`core/invalid/${f}`, false, checkCoreFile(join(coreDir, "invalid"), f, cat, true))
  for (const binding of ["cli", "http", "mcp"]) {
    const dir = join(EXAMPLES, binding)
    for (const f of files(dir)) report(`${binding}/${f}`, true, checkExchangeFile(dir, f, cat, ref))
    for (const f of files(join(dir, "invalid"))) report(`${binding}/invalid/${f}`, false, checkExchangeFile(join(dir, "invalid"), f, cat, ref))
  }
  console.log(`\n${passed} passed, ${failed} failed`)
  process.exit(failed ? 1 : 0)
}

if (import.meta.main) main()

export { deriveInput, deriveOpenApi, MCP_TOOLS, expectedSchemaData, expectedStatus, fullArguments, opIds, projectCatalog, renderCli, statusOf }
export type { Catalog }
