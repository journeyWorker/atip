/**
 * canon's `finding close` as approaches/typescript.md §3.1 sketches it, declared with `defineCommand`: its generated
 * command document is the repository's example `examples/schema-command-canon-finding-close.json` (a 1.0 document,
 * read in place), compared after normalising key order, the report's JSON Schema (`z.toJSONSchema` of its zod
 * object) included; atip's input examples of the command decode with its fragment decoder.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Effect, Exit } from "effect";
import { z } from "zod";
import {
  atMostOne,
  commandDocument,
  conditionOf,
  decodeDocument,
  defineCommand,
  defineError,
  forbids,
  inputOption,
  isJson,
  isJsonObject,
  type Json,
  jsonOption,
  operand,
  Path,
  report,
  requires,
  switchOption,
  toolDescription,
  toolProfile,
} from "../src/index.ts";
import { schemaAnswerProblems } from "../src/validate.ts";

const EXAMPLE = join(
  import.meta.dir,
  "..",
  "..",
  "..",
  "examples",
  "schema-command-canon-finding-close.json",
);

/** One of canon's refusals; their texts are canon's registry's and not part of the command document. */
const refusal = <const Code extends string>(code: Code) =>
  defineError({
    code,
    // canon declares 1.0: a code that ends in no condition gives its row, one that does takes its condition's
    ...(conditionOf(code) === undefined ? { exit: 2, retryable: false } : {}),
    meaning: `canon's ${code}`,
    fix: "See canon schema --errors",
  });

const FindingReasonRequired = refusal("FINDING_REASON_REQUIRED");
const FindingResolutionRevUnexpected = refusal("FINDING_RESOLUTION_REV_UNEXPECTED");
const ERRORS = [
  refusal("CONFIG_MISSING"),
  refusal("CONFIG_UNREADABLE"),
  refusal("FINDING_INVALID_ARGUMENT"),
  refusal("FINDING_NOT_FOUND"),
  FindingReasonRequired,
  FindingResolutionRevUnexpected,
  refusal("FINDING_STAGED"),
  refusal("NO_COMMIT"),
  refusal("OLD_LAYOUT"),
  refusal("PROMOTE_FAILED"),
  refusal("REPO_UNREADABLE"),
  refusal("UNKNOWN_ROLE"),
  refusal("WRITE_FAILED"),
] as const;

const Count = z.int().min(0);
const FindingCloseReport = z
  .object({
    changeId: z.string(),
    round: Count,
    seq: Count,
    disposition: z.string(),
    from: z
      .string()
      .nullable()
      .meta({
        description: "The disposition it moved from; absent when unchanged.",
      })
      .optional(),
    staged: z.string().nullable().optional(),
    committed: z.string().nullable().optional(),
    unchanged: z.boolean().meta({
      description:
        "Proposed: moved from canon's meta.unchanged (spec 6.6); the addition bumps the report to 1.1.",
    }),
  })
  .meta({
    description: "`canon finding close`: the transition staged or committed, or a no-op.",
  });

const FindingIndex = z.int().min(1);

export const findingClose = defineCommand(
  {
    path: ["finding", "close"],
    summary:
      "Move an already-committed finding's disposition (promoted in the same run under `write: { promote: auto }` or with --promote; under `write.promote: manual`, commit it with `canon gate promote`)",
    effect: { kind: "write", idempotency: "replay-safe" },
    operands: [
      operand("change", z.string(), {
        valueName: "CHANGE_ID",
        help: "The change under review — first component of the natural key",
      }),
    ],
    input: z.object({
      round: FindingIndex.meta({
        valueName: "N",
        description: "Which review round raised it (1-based)",
      }),
      seq: FindingIndex.meta({
        valueName: "N",
        description: "Its sequence number within the round (1-based)",
      }),
      disposition: z.enum(["open", "fixed", "rejected", "deferred"]).meta({
        valueName: "DISPOSITION",
        description:
          "Where it lands: fixed / rejected / deferred / open (reopening is a real transition)",
      }),
      resolutionRev: z
        .string()
        .meta({
          valueName: "REV",
          description: "The commit that resolves it; only fixed may carry one",
          defaultNote: "HEAD when --disposition is fixed",
        })
        .optional(),
      reason: z
        .string()
        .meta({
          valueName: "TEXT",
          description: "Why; required for rejected and deferred",
        })
        .optional(),
      actor: z.string().default("canon").meta({
        valueName: "ACTOR_ID",
        description: "The actor recorded as authoring the transition",
      }),
      role: z.string().default("reviewer").meta({
        valueName: "ROLE",
        description: "The role the record is attributed to",
      }),
      session: z
        .string()
        .meta({
          valueName: "SESSION_ID",
          description: "The harness session recorded with the actor",
        })
        .optional(),
      promote: switchOption("Promote this write in the same run"),
      noPromote: switchOption("Keep this write staged even under write: { promote: auto }"),
      repo: Path.meta({
        valueName: "DIR",
        flagOnly: true,
        defaultNote: "the nearest ancestor directory holding a canon.yaml",
        description: "The repo to act on",
      }).optional(),
      as: z
        .enum(["planner", "implementer", "reviewer", "orchestrator"])
        .meta({
          valueName: "ROLE",
          env: "CANON_ROLE",
          flagOnly: true,
          description: "The role you act as; overrides CANON_ROLE",
        })
        .optional(),
    }),
    constraints: [
      requires(
        { name: "disposition", in: ["rejected", "deferred"] },
        ["reason"],
        FindingReasonRequired,
      ),
      forbids(
        { name: "disposition", in: ["open", "rejected", "deferred"] },
        ["resolutionRev"],
        FindingResolutionRevUnexpected,
      ),
      atMostOne(["promote", "noPromote"]),
    ],
    outputs: [report("FindingCloseReport", "1.1", FindingCloseReport)],
    errors: ERRORS,
    batch: { maxItems: 10_000, report: "1.0" },
    maxBytes: 8 * 1024 * 1024,
    examples: [
      'canon finding close add-login --round 1 --seq 1 --disposition rejected --reason "works as designed" --json',
      'canon finding close add-login --input \'{"round":1,"seq":2,"disposition":"fixed"}\' --json',
      'canon finding close --input \'{"operands":["add-login"],"round":1,"seq":1,"disposition":"rejected","reason":"works as designed"}\' --json',
      'canon finding close --input \'[{"operands":["add-login"],"round":1,"seq":1,"disposition":"fixed"}]\' --json',
    ],
    ext: { "x-canon": { roles: ["reviewer"] } },
  },
  (args) =>
    Effect.succeed({
      changeId: args.operands[0],
      round: args.round,
      seq: args.seq,
      disposition: args.disposition,
      unchanged: false,
    }),
);

/**
 * canon's choices: its generic codes, its `--input` and `--json` help, and a description on its fragment schemas. The
 * example is a document of an earlier minor (canon declares 1.0), so the profile declares 1.3, the last minor whose
 * command document has that form (spec 15.7).
 */
const CANON = toolProfile({
  name: "canon",
  contractVersion: "1.3",
  genericErrors: [
    "BATCH_INCOMPLETE",
    "INPUT_CONFLICT",
    "INPUT_INVALID",
    "INPUT_TOO_LARGE",
    "INTERNAL",
    "USAGE",
  ],
  sharedOptions: () => [
    inputOption(
      "The arguments as JSON: an object (one run) or an array / NDJSON file or - (a batch); keys are the option names in camelCase, operands an array",
    ),
    jsonOption("Output JSON instead of the human-readable form"),
  ],
  fragment: { description: () => "Fragment schema: no required keys (spec 9.10)." },
});

/** A JSON value with every object's keys sorted: key order is the one thing the comparison ignores. */
const sorted = (value: Json): Json => {
  if (Array.isArray(value)) return value.map(sorted);
  if (!isJsonObject(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .toSorted()
      .map((key) => [key, sorted(value[key] ?? null)]),
  );
};

const example = (): Json => {
  const parsed: unknown = JSON.parse(readFileSync(EXAMPLE, "utf8"));
  const data =
    typeof parsed === "object" && parsed !== null && "data" in parsed ? parsed.data : undefined;
  if (!isJson(data)) throw new Error("the example's data is no JSON");
  return data;
};

describe("canon's finding close, declared with defineCommand", () => {
  test("the generated command document is atip's example, key order aside", () => {
    const generated = commandDocument(findingClose.description, CANON);
    const expected = example();
    if (!isJsonObject(expected)) throw new Error("the example has no data");
    // the report's schema included: zod writes a nullable member `type: [X, "null"]` and leaves z.int()'s safe range
    // implied, as the example does
    expect(sorted(generated)).toEqual(sorted(expected));
  });

  test("the generated answer is an atip/1 schema answer", () => {
    const document = commandDocument(findingClose.description, CANON);
    const meta = {
      schemaVersion: CANON.contractVersion,
      tool: "canon",
      toolVersion: "0.31.0",
      command: "schema",
      contract: "atip/1",
      contractVersion: CANON.contractVersion,
    };
    expect(schemaAnswerProblems({ ok: true, data: document, meta })).toEqual([]);
  });

  test("atip's input examples of the command decode with its fragment decoder", async () => {
    // the repository's examples/input-canon-finding-close*.json, read in place; the command as canon describes it, so
    // its flag-only options are canon's
    const close = toolDescription(findingClose.description, CANON);
    const input = (suffix: string): unknown =>
      JSON.parse(
        readFileSync(
          join(import.meta.dir, "..", "..", "..", "examples", `input-canon-finding-close${suffix}.json`),
          "utf8",
        ),
      );
    expect(await Effect.runPromiseExit(decodeDocument(close, input("")))).toEqual(
      Exit.succeed({
        operands: ["add-login"],
        round: 1,
        seq: 2,
        disposition: "rejected",
        reason: "works as designed",
      }),
    );
    expect(await Effect.runPromiseExit(decodeDocument(close, input("-numeric")))).toEqual(
      Exit.succeed({ operands: ["add-login"], round: 1, seq: 2, disposition: "fixed" }),
    );
    expect(await Effect.runPromiseExit(decodeDocument(close, input("-fragment")))).toEqual(
      Exit.succeed({ reason: "works as designed" }),
    );
    const batch = input("-batch");
    if (!Array.isArray(batch)) throw new Error("the batch example is no array");
    for (const item of batch)
      expect(Exit.isSuccess(await Effect.runPromiseExit(decodeDocument(close, item)))).toBe(true);
    // a flag-only key is no member of a document (spec 10.6)
    expect(Exit.isFailure(await Effect.runPromiseExit(decodeDocument(close, { repo: "." })))).toBe(
      true,
    );
  });
});
