/**
 * The catalog `defineTool` derives for acme equals the reference catalog of examples/core: every `schema` answer
 * (`schema-<kind>-acme[.<selector>].json`) is what acme's `schema` operation answers on the CLI for that selector, with
 * zod schemas (test/acme.ts) and with Effect Schema (test/acme-effect.ts). The Effect acme's output schemas say what
 * the recorded ones say as Effect Schema writes it; `EFFECT_OUTPUT_SCHEMAS` names each place where its words differ.
 */
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { type Json, sortedJson } from "../src/json.ts";
import { acme } from "./acme.ts";
import { acmeEffect } from "./acme-effect.ts";

const CORE = new URL("../../../examples/core/", import.meta.url);
const SELECTOR: Readonly<Record<string, (selector: string) => Record<string, unknown>>> = {
  tree: () => ({}),
  group: (selector) => ({ operation: selector }),
  operation: (selector) => ({ operation: selector }),
  schemas: (selector) => ({ operation: selector, schemas: true }),
  errors: () => ({ errors: true }),
  error: (selector) => ({ error: selector }),
  warnings: () => ({ warnings: true }),
  warning: (selector) => ({ warning: selector }),
};

const SAFE = 9007199254740991;
/** `Schema.Int`: Effect states the safe-integer bounds (Annex V3) that the recorded schemas leave unsaid. */
const int = (minimum = -SAFE) => ({ type: "integer", minimum, maximum: SAFE });
/** `Schema.Literals`: Effect writes `type: "string"` beside the `enum` (and an `enum` of one for a `const`). */
const strings = (...values: ReadonlyArray<string>) => ({ type: "string", enum: values });

/**
 * Where the output schemas the Effect acme publishes differ from the recorded ones: the operation, the pointer into its
 * `schemas` answer's `schemas`, and the value Effect publishes there (`undefined`: none). Each says the same of the
 * data acme answers; the reason is on the line.
 */
const EFFECT_OUTPUT_SCHEMAS: ReadonlyArray<readonly [string, string, Json | undefined]> = [
  ["build", "/BuildResult/properties/artifacts", int(0)],
  ["build", "/BuildEvent/properties/status", strings("started", "done")],
  ["deploy_history", "/DeployHistoryReport/properties/deployments/items/properties/state", strings("succeeded", "failed", "running")],
  ["deploy_start", "/DeployAccepted/properties/state", { ...strings("accepted"), description: "Accepted, not done" }],
  ["deploy_status", "/DeployStatus/properties/state", strings("accepted", "running", "done", "failed", "cancelled")],
  ["filter_test", "/FilterTestReport/properties/matched", int(0)],
  ["lint", "/LintReport/properties/files/items/properties/problems", int(0)],
  ["member_export", "/ExportPage/properties/total", int(0)],
  ["member_export", "/ExportRow/properties/id", int()],
  ["member_find", "/MemberFindReport/properties/members/items/properties/id", int()],
  ["member_list", "/MemberRow/properties/id", int()],
  // a structural enum: Effect has no enum of objects; a union of closed objects of literals admits the same values
  [
    "member_list",
    "/MemberRow/properties/badge",
    {
      anyOf: [
        { type: "object", properties: { kind: strings("gold") }, required: ["kind"], additionalProperties: false },
        {
          type: "object",
          properties: { kind: strings("silver"), since: { type: "number", enum: [2024] } },
          required: ["kind", "since"],
          additionalProperties: false,
        },
      ],
      description: "A structural enum on a member kept whole: allowed, since it is not a cut node (Annex F5).",
    },
  ],
  // `not` has no Effect Schema: the note is any JSON value, and its description says it is never a whole Profile
  [
    "member_list",
    "/MemberRow/properties/note",
    {
      description:
        "Free-form note; never a whole Profile. Not a cut node, so projection leaves its schema, and the shared Profile it names, unchanged.",
    },
  ],
  // a union of scalars: Effect writes anyOf where the recording writes a list of types
  ["member_list", "/MemberRow/properties/attributes/additionalProperties", { anyOf: [{ type: "string" }, { type: "number" }, { type: "boolean" }] }],
  // a record of any JSON: Effect writes the bare object the recording spells with an empty properties member
  ["member_list", "/MemberRow/properties/settings/properties", undefined],
  ["member_list", "/MemberRow/properties/settings/additionalProperties", undefined],
  ["member_list", "/Profile/properties/timezone", strings("UTC", "Asia/Seoul", "Europe/Berlin")],
  ["member_purge", "/PurgeReport/properties/effects/items/properties/action", strings("delete", "append")],
  ["member_purge", "/PurgeReport/properties/deleted", { ...int(0), description: "Present after a commit" }],
  ["member_roster", "/RosterRow/properties/id", int()],
  ["member_select", "/MemberSelectReport/properties/members/items/properties/id", int()],
  ["member_select", "/MemberSelectReport/properties/members/items/properties/role", strings("owner", "maintainer", "member")],
  ["member_show", "/MemberRow/properties/id", int()],
  ["member_show", "/Profile/properties/timezone", strings("UTC", "Asia/Seoul", "Europe/Berlin")],
  ["member_tag", "/MemberTagReport/properties/number", int()],
];

/** `schemas` with `value` at `pointer` (removed for `undefined`). */
const patched = (schemas: Record<string, Json>, pointer: string, value: Json | undefined): void => {
  const tokens = pointer.slice(1).split("/");
  const last = tokens.pop() as string;
  const parent = tokens.reduce((node: Record<string, Json>, token) => node[token] as Record<string, Json>, schemas);
  if (value === undefined) delete parent[last];
  else parent[last] = value;
};

const files = readdirSync(CORE).filter((name) => /^schema-[a-z]+-acme(\.[^.]+)?\.json$/.test(name) && name !== "schema-tree-acme.search.json");

for (const [library, make] of [
  ["zod", acme],
  ["Effect Schema", acmeEffect],
] as const)
  test.each(files)(`${library}: %s`, async (name) => {
    const [, kind, selector] = /^schema-([a-z]+)-acme(?:\.([^.]+))?\.json$/.exec(name) as RegExpExecArray;
    const answer = await make().handle("cli", { operation: "schema", arguments: SELECTOR[kind as string]?.(selector ?? "") ?? {} });
    expect(answer.kind).toBe("envelope");
    const expected = JSON.parse(readFileSync(new URL(name, CORE), "utf8")) as { data: { schemas?: Record<string, Json> } };
    if (library === "Effect Schema" && kind === "schemas")
      for (const [operation, pointer, value] of EFFECT_OUTPUT_SCHEMAS)
        if (operation === selector) patched(expected.data.schemas ?? {}, pointer, value);
    expect(sortedJson(answer.kind === "envelope" ? answer.envelope : undefined)).toBe(sortedJson(expected));
  });
