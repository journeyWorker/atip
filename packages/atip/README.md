# @journeykit/atip

The [atip/1](https://github.com/journeyWorker/atip) contract for TypeScript command-line tools built on Effect 4 and
zod 4. You declare each command once, with a zod object (`z.object`) as its input. The package derives the argv
parser, the `--input` decoder, the `schema` documents, the error registry and the envelope from that declaration. It
supports the contract's minors 1.1 to 1.6 and follows spec v1.6.1.

**Status: 0.2.0.** 0.2.0 replaced Effect Schema with zod (CHANGELOG "TypeScript 0.2.0"); the API can still change in
0.x minors.

## Install

```sh
bun add @journeykit/atip effect zod
```

`effect` (^4.1.1) is a peer dependency. Your tool and this package must share one copy of Effect, because the
package's `Context` services are only recognised by that copy. Handlers return an `Effect`, and their error channel is
the declared errors' failures. `zod` (^4.6.7) is a dependency: declare your inputs and outputs with zod 4. The
argument metadata you give with `.meta()` lives in zod's global registry, which every zod 4 copy shares. The package
ships ESM JavaScript with `.d.ts` files and runs on Node 22 or later and on Bun.

## A tool in one file

```ts
import { Effect } from "effect";
import { z } from "zod";
import { defineCommand, defineError, defineTool, operand, report, switchOption } from "@journeykit/atip";

const Usage = defineError({
  code: "USAGE",
  exit: 2,
  retryable: false,
  meaning: "The command line is not one acme reads",
  fix: "Run acme schema --json",
});
const Internal = defineError({
  code: "INTERNAL",
  exit: 1,
  retryable: false,
  meaning: "A bug in acme",
  fix: "Report it with the command line",
});
// <SUBJECT>_<CONDITION>: NOT_FOUND gives exit 2, not retryable (spec 7.2)
const MemberNotFound = defineError({
  code: "MEMBER_NOT_FOUND",
  meaning: "No member has this number",
  fix: "List the members: acme member list --json",
});

const memberShow = defineCommand(
  {
    path: ["member", "show"],
    summary: "Show one member",
    effect: { kind: "read" },
    operands: [operand("number", z.int(), { valueName: "NUMBER", help: "The member's number" })],
    input: z.object({ withTags: switchOption("Include the member's tags") }),
    outputs: [report("Member", "1.0", z.object({ number: z.int(), name: z.string() }))],
    errors: [MemberNotFound],
    examples: ["acme member show 7 --json"],
  },
  // args: { operands: readonly [number]; withTags: boolean }; failing with an undeclared error does not compile
  (args) =>
    args.operands[0] === 7
      ? Effect.succeed({ number: 7, name: "Ada" })
      : MemberNotFound.fail({ message: `no member ${args.operands[0]}` }),
);

export const acme = defineTool({
  name: "acme",
  version: "1.0.0",
  level: "L1",
  groups: [{ name: "member", summary: "Members of the roster" }],
  commands: [memberShow],
  errors: [Usage, Internal],
  warnings: [],
  guides: { list: [{ name: "acme", text: () => "# acme" }], default: "acme" },
  profile: { genericErrors: ["USAGE", "INTERNAL"] },
});

acme.tree(); // the `schema --json` tree
acme.document(memberShow); // `schema member show --json`: its options, errors, outputs and examples
acme.errors; // the error registry
```

`packages/atip/smoke.mjs` runs this example against the built package on Node and on Bun.

An option is a field of the input object. What its type does not say goes into `.meta()`: `description` (the help),
`valueName`, `defaultNote`, `env`, `flagOnly`, `short`, `commaList`. A default is `.default(value)`, an optional
option is `.optional()`, and a check inside the domain profile (`.min()`, `.max()`, `.multipleOf()`, `.regex()` with
the `u` flag) becomes the option's published `domain`:

```ts
input: z.object({
  round: z.int().min(1).meta({ valueName: "N", description: "Which review round raised it" }),
  actor: z.string().default("canon").meta({ valueName: "ACTOR_ID", description: "Who acts" }),
  reason: z.string().meta({ valueName: "TEXT", description: "Why" }).optional(),
  tag: z.array(z.string().regex(/^[a-z][a-z0-9-]*$/u)).meta({ valueName: "TAG", description: "A tag" }).optional(),
  force: switchOption("Act without asking"),
}),
```

A check the JSON Schema cannot show (`.refine`, `z.email()`, `.trim()`, a `.refine` on the input object) is refused
when the command is defined: declare it as a validator instead.

## What the package gives

- **Declarations.** `defineCommand` takes the input object (`z.object`), `operand`, `switchOption`, `count`, `json` and
  `Path` for arguments. It takes `requires`, `forbids`, `atLeastOne`, `exactlyOne` and `atMostOne` for
  constraints, plus validators, outputs (`report`, `artifact`) and an optional `batch`. A destructive command's
  handler is `{ plan, commit }`.
- **Errors and warnings.** `defineError` derives the exit and the retryability from the code's condition and types
  the reasons. `defineWarning` defines a warning code.
- **The tool.** `defineTool` builds the tree, the group and command documents, the `--schemas` answer, the error and
  warning registries and the parser. Every check of spec 9 and Annex S2 runs when the tool is defined: pattern
  dialect, comma lists, path shape, one meaning per option name, code names, and every listed code registered.
- **The contract's options and codes.** You don't declare these yourself (`ContractRules`). `--json` goes on every
  command, `--input` on writes, and `--fields` where an output declares `fields`. A destructive command gets
  `--commit` and `--plan-digest`, which require each other, and `PLAN_STALE`. A paged command gets `CURSOR_INVALID`,
  and a batch command gets `BATCH_INCOMPLETE`. `profile.contract` rewords the help texts, chooses which commands take
  `--input`, and names finer codes (`commitPairCode`, `fieldsCode`).
- **The runner.** `runCommandLine` runs one command line through the steps of spec 10.7: parse, `--help` and
  `--version`, `--input` (one document or a batch, spec 10.11), validators, preconditions, the handler. Your hooks
  decide how `--input` is read and how each result is printed. `batchReport` builds a batch report and its
  `BATCH_INCOMPLETE` error.
- **Building blocks for a tool that keeps its own command records.** `parseCommandLine`, `inputArgv` and
  `mergeInput`, the document writers, and `checkSelection`. Also cursors (`pagingOf`, `bindCursor`, `unbindCursor`),
  plan digests (`planDigest`, `commitArgv`, `runDestructive`), field paths, next steps, and the
  rule checks `defineTool` runs (`patternMinorProblems`, `commaListProblems`, `pathShapeProblems`,
  `optionMeaningProblems`, `unregisteredCodeProblems`, `usageReplacementProblems`, `codeNameProblems`,
  `reservedRegistryProblems`).
- **The wire shapes.** `Wire` holds the contract's shapes in zod: the envelope and its `meta`, the error object, the
  error and warning registry rows, the `schema` answer and its eight documents, the guide, the batch report, the
  `--input` document and the stream line. They are the zod form of the specification's `schema/*.schema.json`, which
  stay the normative shapes. `Wire` is a producer's reading (closed, every rule); `CallerWire` is a caller's of an
  earlier minor (spec 15.6: open, without the producer's completeness rules). `wireProblems(shape, value)` lists why a
  value is not of a shape.
- **`@journeykit/atip/validate`.** Checks an envelope, a `schema` answer, a registry row, a guide and a batch report
  against the wire shapes, for your tests (`envelopeProblems`, `schemaAnswerProblems`, `registryEntryProblems`,
  `warningEntryProblems`, `guideProblems`, `batchReportProblems`).

The design is described in
[approaches/typescript.md](https://github.com/journeyWorker/atip/blob/main/approaches/typescript.md) §3.

## Versions

Releases are tagged `atip-ts-vX.Y.Z`. They are versioned separately from the spec and from the Rust crates.
`CONTRACT_VERSION` is the newest contract minor the release supports (`1.6`).

## License

MIT
