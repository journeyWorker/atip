/**
 * What the package needs from a schema library (D51): an operation's input and outputs come from zod or from Effect
 * Schema, and each library plugs in through one `SchemaAdapter` (`zod.ts`, `effect.ts`). Everything else, the
 * argument objects of the catalog, the domains, the published JSON Schemas and the decoding of an input document, is
 * library-neutral and lives in `schemas.ts`.
 *
 * A library reaches the package through Standard Schema (decoding) and its JSON Schema form (draft 2020-12). The facts
 * JSON Schema has no keyword for, `help`, the CLI facts and the package's own tags, travel as metadata: zod's
 * `.meta({...})` and Effect's `.annotate({...})` under the keys `description`, `cli`, `defaultNote` and `x-atip`.
 */
import type { Schema } from "effect";
import type { z } from "zod";
import type { Json, JsonObject } from "./json.ts";

/** The metadata key of the package's own tags on an argument schema. */
export const TAG_KEY = "x-atip";

/** The metadata keys an argument schema carries beside its JSON Schema keywords. */
export const META_KEYS: ReadonlyArray<string> = ["description", "cli", "defaultNote", TAG_KEY];

/**
 * A tag the package puts on an argument schema: a shared argument (`tree.arguments`), a reserved one, a `path`, or a
 * `json` argument with its domain.
 */
export type Tag =
  | { readonly kind: "shared"; readonly name: string }
  | { readonly kind: "reserved"; readonly name: string }
  | { readonly kind: "path" }
  | { readonly kind: "json"; readonly domain: JsonObject };

/** 1 to 255 printable ASCII characters, no space, no control character (ATIP-0019 4.1). */
export const IDEMPOTENCY_KEY_PATTERN = "^[!-~]{1,255}$";

/** One problem of a decoded document: where (its path's tokens) and why. */
export interface DecodeIssue {
  readonly path: ReadonlyArray<string>;
  readonly message: string;
}

/** A decoded document, or its problems. */
export type Decoded = { readonly value: unknown } | { readonly issues: ReadonlyArray<DecodeIssue> };

/** A JSON Schema with the schemas it names under `$defs`, refs as `#/$defs/<Name>`. */
export interface JsonSchemaForm {
  readonly root: JsonObject;
  readonly defs: Readonly<Record<string, JsonObject>>;
}

/** One schema library, as the package uses it. */
export interface SchemaAdapter {
  /** The library's name, for messages. */
  readonly library: string;
  /** Whether `value` is a schema of this library. */
  owns(value: unknown): boolean;
  /** Decodes `value` through Standard Schema `validate`, synchronously. */
  decode(schema: unknown, value: unknown): Decoded;
  /**
   * The JSON Schema (draft 2020-12) of the schema: what a caller sends for an `argument`, what the tool answers for an
   * `output` (zod's output type, Effect's encoded form). The metadata keys of `META_KEYS` stay in it.
   */
  jsonSchema(schema: unknown, use: "argument" | "output"): JsonSchemaForm;
  /** The members of an object schema in order, or `undefined` when the schema is no object. */
  fields(schema: unknown): ReadonlyArray<readonly [string, unknown]> | undefined;
  /** An object schema of one member, `field` under `name`. */
  objectOf(name: string, field: unknown): unknown;
  /** Metadata (`META_KEYS`) the library keeps outside the JSON Schema it publishes. */
  metadata(field: unknown): Readonly<Record<string, unknown>>;
  /** A check of an argument schema its JSON Schema leaves out, by name; `undefined` when every check is published. */
  unpublished(field: unknown): string | undefined;
}

interface StandardResult {
  readonly value?: unknown;
  readonly issues?:
    | ReadonlyArray<{
        readonly message: string;
        readonly path?: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }> | undefined;
      }>
    | undefined;
}

/** A Standard Schema `validate` result as the package reads it; an asynchronous one is refused. */
export const fromStandard = (
  library: string,
  result: StandardResult | Promise<unknown>,
): Decoded => {
  if (result instanceof Promise)
    throw new Error(`a ${library} schema of an operation decodes synchronously`);
  if (result.issues === undefined) return { value: result.value };
  return {
    issues: result.issues.map((issue) => ({
      message: issue.message,
      path: (issue.path ?? []).map((segment) =>
        String(typeof segment === "object" ? segment.key : segment),
      ),
    })),
  };
};

// ---------------------------------------------------------------------------------------------------- types

/** An operation's input: a zod object or an Effect Schema struct. */
// biome-ignore lint/suspicious/noExplicitAny: any struct of fields
export type InputSchema = z.ZodObject | Schema.Struct<any>;

/** An output schema: zod, Effect Schema, or a JSON Schema as it stands. */
export type OutputSchema = z.ZodType | Schema.Top | JsonObject;

/** The arguments a handler gets: the decoded input. */
export type ArgumentsOf<I> = I extends z.ZodType
  ? z.output<I>
  : I extends Schema.Top
    ? I["Type"]
    : never;

/**
 * The `data` of an output, as the package sends it and its published JSON Schema says: zod's output type, Effect's
 * encoded form, any JSON for a JSON Schema.
 */
export type DataOf<S> = S extends z.ZodType
  ? z.output<S>
  : S extends Schema.Top
    ? S["Encoded"]
    : Json;
