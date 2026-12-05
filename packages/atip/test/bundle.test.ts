/**
 * The derived OpenAPI document names no schema by a published `$id` (ATIP-0052 1.1 item 5, ATIP-0004 2.5.1): what `schema`
 * and `skills.get` answer with is in `components.schemas` as `atip.<file>.<def>`, in the typed profile a generator can
 * type. And the module that carries the contract's schemas is what `schema/` holds.
 */
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { Effect } from "effect";
import { z } from "zod";
import { contractComponents, publishedRef } from "../src/bundle.ts";
import { CONTRACT_SCHEMAS } from "../src/contract-schemas.ts";
import { bundleContract, defineCollection, defineOperation, defineTool, type JsonObject, report } from "../src/index.ts";
import { isJsonObject, type Json } from "../src/json.ts";

const tool = defineTool({
  name: "notes",
  version: "1.0.0",
  level: "L2",
  surface: "v1",
  operations: [
    defineOperation(
      { operation: "ping", summary: "Answer pong", effect: "read", input: z.object({}), outputs: [report("Pong", z.object({}))], examples: [{}] },
      () => Effect.succeed({}),
    ),
  ],
  guides: [{ id: "start", description: "Start here", text: "# Start" }],
});

const schemasOf = (document: JsonObject): JsonObject => {
  const components = document["components"];
  const schemas = isJsonObject(components) ? components["schemas"] : undefined;
  if (!isJsonObject(schemas)) throw new Error("no components.schemas");
  return schemas;
};

/** Every `$ref` value of a document, wherever it is. */
const refs = (value: Json): ReadonlyArray<string> =>
  Array.isArray(value)
    ? value.flatMap(refs)
    : isJsonObject(value)
      ? Object.entries(value).flatMap(([key, member]) => (key === "$ref" && typeof member === "string" ? [member] : refs(member)))
      : [];

test("schema/ is what the module of the contract's schemas holds", () => {
  const files = readdirSync(new URL("../../../schema/", import.meta.url)).filter((name) => name.endsWith(".schema.json"));
  expect(Object.keys(CONTRACT_SCHEMAS).toSorted(), "regenerate with `bun run scripts/contract-schemas.ts`").toEqual(
    files.map((name) => name.slice(0, -".schema.json".length)).toSorted(),
  );
  for (const name of files)
    expect(CONTRACT_SCHEMAS[name.slice(0, -".schema.json".length)], name).toEqual(JSON.parse(readFileSync(new URL(`../../../schema/${name}`, import.meta.url), "utf8")));
});

test("the derived document refers to no published $id, and every reference resolves in it", () => {
  const document = tool.openApi();
  const schemas = schemasOf(document);
  expect(JSON.stringify(document)).not.toContain("atip.chorok.dev");
  expect(schemas["schema.SchemaAnswer"]).toEqual({ $ref: "#/components/schemas/atip.catalog.data" });
  expect(schemas["skills.get.Guide"]).toEqual({ $ref: "#/components/schemas/atip.guide" });
  for (const reference of refs(document as Json)) {
    expect(reference.startsWith("#/components/schemas/"), reference).toBe(true);
    expect(Object.hasOwn(schemas, reference.slice("#/components/schemas/".length)), `${reference} dangles`).toBe(true);
  }
});

test("every schema of the contract comes out in the typed profile", () => {
  const wanted = new Map();
  for (const [stem, file] of Object.entries(CONTRACT_SCHEMAS)) {
    wanted.set(`atip.${stem}`, { stem, def: undefined });
    for (const def of Object.keys((file["$defs"] ?? {}) as object)) wanted.set(`atip.${stem}.${def}`, { stem, def });
  }
  const made = contractComponents(wanted);
  expect(Object.keys(made).length).toBeGreaterThan(60);
  // a keyword where it is a keyword, not a property that has its name: `domainNode` has a property `const`
  const check = (name: string, node: Json): void => {
    if (!isJsonObject(node)) return;
    for (const key of ["$id", "$schema", "$defs", "not", "propertyNames", "patternProperties"]) expect(Object.hasOwn(node, key), `${name} keeps ${key}`).toBe(false);
    expect(node["additionalProperties"], `${name} stays closed`).not.toBe(false);
    const kinds = node["type"];
    if (Array.isArray(kinds)) expect(kinds.filter((kind) => kind !== "null").length, `${name} keeps a type of several types`).toBeLessThanOrEqual(1);
    for (const branch of (node["allOf"] ?? []) as ReadonlyArray<Json>)
      expect(["properties", "$ref", "type", "items", "enum", "const", "additionalProperties"].some((key) => isJsonObject(branch) && Object.hasOwn(branch, key)), `${name} keeps a constraint-only allOf branch`).toBe(true);
    for (const key of ["items", "additionalProperties", "contains"]) check(name, node[key] as Json);
    for (const key of ["allOf", "anyOf", "oneOf", "prefixItems"]) for (const child of (node[key] ?? []) as ReadonlyArray<Json>) check(name, child);
    if (isJsonObject(node["properties"])) for (const child of Object.values(node["properties"])) check(name, child);
  };
  for (const [name, schema] of Object.entries(made)) {
    check(name, schema);
    for (const reference of refs(schema)) expect(Object.hasOwn(made, reference.slice("#/components/schemas/".length)), `${name}: ${reference}`).toBe(true);
  }
});

test("a published reference is named by file and def", () => {
  expect(publishedRef("https://atip.chorok.dev/2/registry-entry.schema.json#/$defs/reason")).toEqual({ stem: "registry-entry", def: "reason" });
  expect(publishedRef("https://atip.chorok.dev/2/guide.schema.json")).toEqual({ stem: "guide", def: undefined });
  expect(publishedRef("https://atip.chorok.dev/2/guide.schema.json#/properties/id")).toBeUndefined();
  expect(publishedRef("https://example.com/2/guide.schema.json")).toBeUndefined();
});

test("no operation is named atip and no collection, since the components of its operations would be the contract's", () => {
  const ping = { summary: "Answer pong", effect: "read", input: z.object({}), outputs: [report("Pong", z.object({}))], examples: [{}] } as const;
  expect(() => defineOperation({ operation: "atip", ...ping }, () => Effect.succeed({}))).toThrow("ATIP-0052 1.1 item 5");
  expect(() => defineOperation({ operation: "atip.list", ...ping }, () => Effect.succeed({}))).toThrow("ATIP-0052 1.1 item 5");
  expect(() => defineCollection({ collection: "atip", summary: "Atip" })).toThrow("ATIP-0052 1.1 item 5");
});

test("a document written elsewhere is bundled as the derivation bundles it, inline schemas included, the input untouched", () => {
  const derived = tool.openApi();
  // the document a tool writes by hand: the derivation's, with the two discovery answers back on the published $id
  const written = structuredClone(derived) as Record<string, Json>;
  const schemas = schemasOf(written as JsonObject) as Record<string, Json>;
  for (const name of Object.keys(schemas)) if (name.startsWith("atip.")) delete schemas[name];
  schemas["schema.SchemaAnswer"] = { $ref: "https://atip.chorok.dev/2/catalog.schema.json#/$defs/data" };
  schemas["skills.get.Guide"] = { $ref: "https://atip.chorok.dev/2/guide.schema.json" };
  const before = structuredClone(written);
  expect(bundleContract(written)).toEqual(derived);
  expect(written, "the input is not changed").toEqual(before);

  // an inline schema under a path and one under properties
  const inline = {
    openapi: "3.2.1",
    paths: {
      "/v1/step": {
        post: {
          requestBody: { content: { "application/json": { schema: { $ref: "https://atip.chorok.dev/2/step.schema.json" } } } },
          responses: {
            "200": {
              description: "OK",
              content: { "application/json": { schema: { type: "object", properties: { guide: { $ref: "https://atip.chorok.dev/2/guide.schema.json" } } } } },
            },
          },
        },
      },
    },
  };
  const bundled = bundleContract(inline) as unknown as Json;
  expect(JSON.stringify(bundled)).not.toContain("atip.chorok.dev");
  const made = schemasOf(bundled as JsonObject);
  expect(Object.hasOwn(made, "atip.step")).toBe(true);
  expect(Object.hasOwn(made, "atip.guide")).toBe(true);
  for (const reference of refs(bundled)) expect(Object.hasOwn(made, reference.slice("#/components/schemas/".length)), `${reference} dangles`).toBe(true);
});

test("a hand-written document with a component named atip.* is refused", () => {
  expect(() => bundleContract({ components: { schemas: { "atip.mine": { type: "object" } } } })).toThrow("ATIP-0052 1.1 item 5");
});

test("a value shaped like a published reference inside example data is left as it is", () => {
  const value = { $ref: "https://atip.chorok.dev/2/guide.schema.json" };
  const bundled = bundleContract({ components: { schemas: { Shown: { type: "object", example: value, default: value } } } });
  expect(bundled.components.schemas.Shown.example).toEqual(value);
  expect(bundled.components.schemas.Shown.default).toEqual(value);
});

test("a property named like a data member is still a schema", () => {
  const bundled = bundleContract({
    components: { schemas: { Shown: { type: "object", properties: { default: { $ref: "https://atip.chorok.dev/2/guide.schema.json" } } } } },
  });
  expect(bundled.components.schemas.Shown.properties.default).toEqual({ $ref: "#/components/schemas/atip.guide" });
});
