/**
 * `@journeykit/atip/zod`: zod 4 as an operation's schema library. The adapter reads a zod schema through Standard
 * Schema and `z.toJSONSchema`; the argument helpers give the reserved arguments in their fixed shapes, `path` and `json`
 * arguments, and shared arguments, as zod schemas. Metadata is `.meta({ description, cli, defaultNote })` or
 * `.describe(...)`.
 */
import { z } from "zod";
import type { Json, JsonObject } from "./json.ts";
import { fromStandard, IDEMPOTENCY_KEY_PATTERN, type JsonSchemaForm, type SchemaAdapter, TAG_KEY, type Tag } from "./schema-adapter.ts";
import { checkValue } from "./schema-check.ts";

const isZod = (value: unknown): value is z.ZodType => value instanceof z.ZodType;

/** The wrapped schema of a zod definition (`optional`, `default`, …) and an array's element. */
const children = (schema: z.ZodType): ReadonlyArray<z.ZodType> => {
  const def: object = schema._zod.def;
  return ["innerType", "element"].map((key) => Reflect.get(def, key)).filter(isZod);
};

export const zodAdapter: SchemaAdapter = {
  library: "zod",
  owns: isZod,
  decode: (schema, value) => fromStandard("zod", (schema as z.ZodType)["~standard"].validate(value)),
  jsonSchema: (schema, use): JsonSchemaForm => {
    const options = { target: "draft-2020-12", io: use === "argument" ? "input" : "output", unrepresentable: "any" } as const;
    const json = z.toJSONSchema(schema as z.ZodType, options) as Record<string, Json>;
    const defs = json["$defs"];
    delete json["$schema"];
    delete json["$defs"];
    return { root: json, defs: (defs ?? {}) as Record<string, JsonObject> };
  },
  fields: (schema) => (schema instanceof z.ZodObject ? Object.entries(schema.shape as Record<string, unknown>) : undefined),
  objectOf: (name, field) => z.object({ [name]: field as z.ZodType }),
  // zod's JSON Schema carries the metadata itself
  metadata: () => ({}),
  unpublished: (field) => {
    const todo = [field as z.ZodType];
    while (todo.length > 0) {
      const schema = todo.pop() as z.ZodType;
      const checks: ReadonlyArray<{ readonly _zod: { readonly def: { readonly check: string } } }> =
        Reflect.get(schema._zod.def, "checks") ?? [];
      if (checks.some((check) => check._zod.def.check === "custom")) return "a .refine() check";
      todo.push(...children(schema));
    }
    return undefined;
  },
};

const tagged = <S extends z.ZodType>(schema: S, tag: Tag): S => schema.meta({ [TAG_KEY]: tag as unknown as Json }) as S;

/**
 * An argument shared by several operations (core 12.3 `tree.arguments`): every operation that uses it refers to it by
 * name. An operation that changes it (`.optional()`, another default) declares a schema of its own instead.
 */
export const sharedArgument = <S extends z.ZodType>(name: string, schema: S): S => tagged(schema, { kind: "shared", name });

/** A `path` argument (core 4.2.1): a string naming a file-system path, only in catalogs whose caller shares the files. */
export const pathArgument = (): z.ZodString => tagged(z.string(), { kind: "path" });

/** A `json` argument (core 4.2.1): any JSON value but a top-level `null`, restricted by `domain` (Annex V1). */
export const jsonArgument = (domain: JsonObject = {}): z.ZodType<Json> =>
  tagged(
    z.custom<Json>((value) => value !== null && value !== undefined && checkValue(value as Json, { ...domain }) === undefined),
    { kind: "json", domain },
  );

const reservedArgument = <S extends z.ZodType>(name: string, schema: S): S => tagged(schema, { kind: "reserved", name });

/**
 * The reserved arguments in their fixed shapes (core 4.3.1), listed by name in the operation document. An operation
 * that gives one a default or its own help declares it in full under the same name instead (core 12.5.1).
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
