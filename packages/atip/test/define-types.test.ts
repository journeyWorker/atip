/**
 * The types `defineOperation` gives a handler, checked by `bun run typecheck`: every `@ts-expect-error` line must be an
 * error. The handler's arguments come from the zod input, its result from the output schema, its error channel from
 * the declared errors and the core codes.
 */
import { expect, test } from "bun:test";
import { Effect } from "effect";
import { z } from "zod";
import { CoreErrors, defineError, defineOperation, report } from "../src/index.ts";

const Declared = defineError({ code: "MEMBER_NOT_FOUND", meaning: "No member", fix: "List the members" });
const Undeclared = defineError({ code: "TEAM_NOT_FOUND", meaning: "No team", fix: "Check the team" });

const spec = {
  operation: "member_show",
  summary: "Show a member",
  effect: "read",
  input: z.object({ number: z.int().describe("The number") }),
  outputs: [report("Member", z.object({ name: z.string() }))],
  errors: [Declared],
  examples: [{ number: 1 }],
} as const;

test("handlers are typed by the declaration", () => {
  defineOperation(spec, (args) => (args.number === 1 ? Effect.succeed({ name: "Ada" }) : Declared.fail({ message: "no member" })));
  defineOperation(spec, () => CoreErrors.UNVERIFIABLE.fail({ message: "nothing to examine" }));
  // @ts-expect-error an undeclared error is not in the handler's error channel
  defineOperation(spec, () => Undeclared.fail({ message: "no team" }));
  // @ts-expect-error the data follows the output schema
  defineOperation(spec, () => Effect.succeed({ title: "Ada" }));
  // @ts-expect-error the arguments are the input's output type
  defineOperation(spec, (args) => Effect.succeed({ name: args.team }));
  expect(true).toBe(true);
});
