/**
 * The schemas `defineTool` refuses, whatever their library (D51): an argument check its JSON Schema leaves out, an
 * argument that is no value type, a domain outside Annex V, a published schema outside the subset of Annex S2 rule 18,
 * and a shared argument declared two ways. Each refusal names the operation, the argument or schema, and the rule.
 */
import { describe, expect, test } from "bun:test";
import { Effect, Schema } from "effect";
import { z } from "zod";
import { defineOperation, defineTool, type InputSchema, type OutputSchema, report } from "../src/index.ts";
import { sharedArgument as effectShared } from "../src/effect.ts";
import { sharedArgument as zodShared } from "../src/zod.ts";

const tool = (input: InputSchema, output: OutputSchema = { type: "object" }, schemas: Record<string, OutputSchema & object> = {}) =>
  defineTool({
    name: "probe",
    version: "1.0.0",
    level: "L1",
    groups: { probe: "The probe" },
    operations: [
      defineOperation(
        {
          operation: "probe_run",
          summary: "Run the probe",
          effect: "read",
          input,
          outputs: [report("ProbeReport", output)],
          ...(Object.keys(schemas).length === 0 ? {} : { schemas: schemas as Record<string, { readonly [key: string]: never }> }),
          examples: [{}],
        },
        () => Effect.succeed({}),
      ),
    ],
  });

describe("Effect Schema arguments", () => {
  test("a pattern without the u flag is refused: Effect publishes no pattern for it", () => {
    expect(() => tool(Schema.Struct({ name: Schema.String.check(Schema.isPattern(/^[a-z]+$/)).annotate({ description: "A name" }) }))).toThrow(
      /probe_run: argument name: its Effect Schema schema checks the check ".*", which its JSON Schema leaves out/,
    );
  });

  test("a filter without a JSON Schema is refused", () => {
    const even = Schema.makeFilter((value: number) => value % 2 === 0, { expected: "an even number" });
    expect(() => tool(Schema.Struct({ count: Schema.Int.check(even).annotate({ description: "A count" }) }))).toThrow(
      /argument count: .*checks the check "an even number", which its JSON Schema leaves out; .* make it a validator/,
    );
  });

  test("Schema.optional is refused for Schema.optionalKey: it admits undefined, a union with null in JSON", () => {
    expect(() => tool(Schema.Struct({ group: Schema.optional(Schema.String).annotate({ description: "A group" }) }))).toThrow(
      /argument group: .* is no argument value type .*Schema\.optionalKey/,
    );
  });

  test("Schema.Number is refused for Schema.Finite: it admits the non-finite numbers", () => {
    expect(() => tool(Schema.Struct({ weight: Schema.Number.annotate({ description: "A weight" }) }))).toThrow(
      /argument weight: .* is no argument value type .*Schema\.Finite/,
    );
  });

  test("a pattern outside the I-Regexp profile is refused (Annex V2)", () => {
    expect(() => tool(Schema.Struct({ code: Schema.String.check(Schema.isPattern(/^a.b$/u)).annotate({ description: "A code" }) }))).toThrow(
      /argument code: the pattern \^a\.b\$ \. outside a character class at offset 1 \(Annex V2\)/,
    );
  });

  test("an argument without a description is refused", () => {
    expect(() => tool(Schema.Struct({ page: Schema.String }))).toThrow(/argument page: give it a description/);
  });

  test("a shared argument declared otherwise by one operation is refused", () => {
    const team = effectShared("team", Schema.String.annotate({ description: "The team" }));
    const operation = (id: string, input: InputSchema) =>
      defineOperation(
        { operation: id, summary: "Run", effect: "read", input, outputs: [report("Report", { type: "object" })], examples: [{}] },
        () => Effect.succeed({}),
      );
    expect(() =>
      defineTool({
        name: "probe",
        version: "1.0.0",
        level: "L1",
        operations: [operation("team_show", Schema.Struct({ team })), operation("team_list", Schema.Struct({ team: Schema.optionalKey(team) }))],
      }),
    ).toThrow(/team_list: shared argument team differs from its other uses; .* without sharedArgument/);
  });
});

describe("zod arguments", () => {
  test("a .refine() check is refused: its JSON Schema leaves it out", () => {
    expect(() => tool(z.object({ count: z.int().refine((value) => value % 2 === 0).describe("A count") }))).toThrow(
      /probe_run: argument count: its zod schema checks a \.refine\(\) check, which its JSON Schema leaves out/,
    );
  });

  test("a pattern outside the I-Regexp profile is refused (Annex V2), as for Effect Schema", () => {
    expect(() => tool(z.object({ code: z.string().regex(/^a|b$/u).describe("A code") }))).toThrow(
      /argument code: the pattern \^a\|b\$ \| outside parentheses .* \(Annex V2\)/,
    );
  });

  test("a restriction of a repeatable argument's list is refused (Annex V1)", () => {
    expect(() => tool(z.object({ tag: z.array(z.string()).max(3).describe("A tag") }))).toThrow(
      /argument tag: maxItems restricts the list of a repeatable argument, which no domain states \(Annex V1\)/,
    );
  });

  test("a shared argument declared otherwise is refused", () => {
    const team = zodShared("team", z.string().describe("The team"));
    const operation = (id: string, input: InputSchema) =>
      defineOperation(
        { operation: id, summary: "Run", effect: "read", input, outputs: [report("Report", { type: "object" })], examples: [{}] },
        () => Effect.succeed({}),
      );
    expect(() =>
      defineTool({
        name: "probe",
        version: "1.0.0",
        level: "L1",
        operations: [operation("team_show", z.object({ team })), operation("team_list", z.object({ team: team.optional() }))],
      }),
    ).toThrow(/team_list: shared argument team differs from its other uses/);
  });
});

describe("published schemas (Annex S2 rule 18)", () => {
  const input = Schema.Struct({});

  test("an output JSON Schema with if/then is refused", () => {
    expect(() => tool(input, { type: "object", if: { required: ["a"] }, then: { required: ["b"] } })).toThrow(
      /probe_run: output schema ProbeReport: its JSON Schema uses if, outside the subset a catalog publishes \(Annex S2 rule 18\)/,
    );
  });

  test("a named schema with unevaluatedProperties is refused", () => {
    expect(() =>
      tool(input, { $ref: "#/schemas/Row" }, { Row: { type: "object", unevaluatedProperties: false } }),
    ).toThrow(/probe_run: schema Row: its JSON Schema uses unevaluatedProperties/);
  });

  test("an Effect Schema output keeps to the subset", () => {
    expect(() => tool(input, Schema.Struct({ total: Schema.Int, rows: Schema.Array(Schema.Struct({ id: Schema.String })) }))).not.toThrow();
  });
});
