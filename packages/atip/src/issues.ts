/**
 * Arguments that do not decode (spec 10.7): every refused value with a JSON pointer into the decoded record, which is
 * the `--input` document's own pointer when a document gave it (`/round`, `/operands/0`). `argvField` turns a pointer
 * into what argv calls the value (`--max-minutes`, `<change>`), for a refusal's `field`.
 */
import { Data } from "effect";
import type { z } from "zod";
import { optionName } from "./description.ts";
import { problemsOf } from "./wire.ts";

/**
 * One refused value: where it is and why; `env` names the environment variable the value came from (spec 10.7 step 5),
 * when it was no argv or document value, so a tool can say which variable to fix.
 */
export interface ArgumentIssue {
  readonly pointer: string;
  readonly message: string;
  readonly env?: string;
}

/** Arguments that do not decode: from argv (`argv`), from an `--input` document (`document`), or after the merge. */
export class ArgumentsError extends Data.TaggedError("ArgumentsError")<{
  readonly source: "argv" | "document" | "arguments";
  readonly issues: ReadonlyArray<ArgumentIssue>;
}> {}

/** A decoding failure as refused values, each pointer under `prefix` (`/operands` for the operands' tuple). */
export const argumentIssues = (error: z.ZodError, prefix = ""): ReadonlyArray<ArgumentIssue> =>
  problemsOf(error.issues, prefix);

const unescape = (segment: string): string => segment.replaceAll("~1", "/").replaceAll("~0", "~");

/**
 * What argv calls the value an issue pointer names: an option's long name (`/maxMinutes` → `--max-minutes`, an element
 * of a repeatable one too), an operand's name in angle brackets (`/operands/1` → `<target>`, every element past the
 * fixed ones the variadic operand's); undefined for a pointer at no argument (the record itself, an excess operand).
 * `operands` are the command's operands in order (`CommandDescription.operands`).
 */
export const argvField = (
  pointer: string,
  operands: ReadonlyArray<{ readonly name: string; readonly variadic: boolean }>,
): string | undefined => {
  const [, first, second] = pointer.split("/").map(unescape);
  if (first === undefined || first === "") return undefined;
  if (first !== "operands") return `--${optionName(first)}`;
  const index = Number(second);
  if (second === undefined || second === "" || !Number.isInteger(index) || index < 0)
    return undefined;
  const last = operands.at(-1);
  const operand = operands[index] ?? (last !== undefined && last.variadic ? last : undefined);
  return operand === undefined ? undefined : `<${operand.name}>`;
};
