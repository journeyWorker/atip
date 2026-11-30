/**
 * The contract's identifier and minors, its reserved codes and reasons, and the registry rules of each minor (spec
 * 6.6, 7.3, 15.5). The wire shapes themselves (the envelope, the error object, the registry rows) are wire.ts's.
 */
import { CONDITIONS, conditionOf, RETRYABLE_EITHER_WAY } from "./conditions.ts";
import type { RegistryEntry } from "./wire.ts";

/** The contract identifier every envelope carries in `meta.contract` (spec 6.6). */
export const CONTRACT = "atip/1";

/**
 * The contract minors this library implements, oldest first (spec 15.5): a tool declares one of them, and one build of
 * a tool declares it everywhere and emits nothing a later minor added. A rule a minor adds for its own documents holds
 * only for a tool that declares that minor or a later one ({@link declaresAtLeast}); a tool that declares an earlier
 * minor keeps that minor's behaviour. A minor may also withdraw, for its own documents, what the one before it only
 * recommended: `STOPPED_MIDWAY` is a core code for a tool that declares exactly 1.2 and no later (spec 15.1, 15.7).
 */
export const CONTRACT_MINORS = ["1.1", "1.2", "1.3", "1.4", "1.5", "1.6"] as const;
export type ContractMinor = (typeof CONTRACT_MINORS)[number];

/** The newest minor this library implements, the one a tool declares unless it says otherwise (`meta.contractVersion`). */
export const CONTRACT_VERSION = "1.6" satisfies ContractMinor;

/** Whether a tool that declares `declared` is held to the rules `since` added (Annex S2 rule 16). */
export const declaresAtLeast = (declared: ContractMinor, since: ContractMinor): boolean =>
  CONTRACT_MINORS.indexOf(declared) >= CONTRACT_MINORS.indexOf(since);

/**
 * The reserved reasons of 1.1 (spec 7.3.3): the name a tool uses when it registers a reason for one of these situations
 * under the reserved code, so that callers branch on it across tools.
 */
export const RESERVED_REASONS = {
  INPUT_INVALID: [
    "UNREADABLE",
    "STDIN_TTY",
    "EMPTY",
    "NOT_JSON",
    "NOT_OBJECT",
    "BATCH_UNSUPPORTED",
    "UNKNOWN_KEY",
    "FLAG_ONLY_KEY",
    "INVALID_VALUE",
  ],
  INPUT_TOO_LARGE: ["TOO_MANY_BYTES", "TOO_MANY_ITEMS"],
  CURSOR_INVALID: ["FOREIGN", "ARGUMENTS_CHANGED", "EXPIRED"],
} as const;

/**
 * The reserved reason of a tool that declares exactly 1.2 (spec 7.2.3 of the 1.2 text): `PLAN_STALE` under
 * `STOPPED_MIDWAY`, a commit that detected, after it made some of the effects, that the plan changed (11.7). A tool that
 * declares 1.3 has no `STOPPED_MIDWAY`: its stop part-way is its own `<SUBJECT>_INCOMPLETE` whose reasons are the
 * refused codes (spec 8.3.2).
 */
const RESERVED_REASONS_AT_1_2 = { STOPPED_MIDWAY: ["PLAN_STALE"] } as const;

/** The reserved reasons of a tool that declares `minor`, by code. */
export const reservedReasons = (
  minor: ContractMinor,
): Readonly<Record<string, ReadonlyArray<string>>> =>
  minor === "1.2" ? { ...RESERVED_REASONS, ...RESERVED_REASONS_AT_1_2 } : RESERVED_REASONS;

/** A reserved code's exit and retryability (spec 7.3.1). */
export interface ReservedRow {
  readonly exit: 1 | 2;
  readonly retryable: false;
}

/**
 * The twelve core codes of spec 7.3.1 with their exit and retryability (the reserved situations of 1.0 and 1.1; in 1.3
 * the core set again): a tool that can produce one of them uses this code and registers it with these values.
 */
export const RESERVED: Readonly<Record<string, ReservedRow>> = {
  USAGE: { exit: 2, retryable: false },
  UNKNOWN_COMMAND: { exit: 2, retryable: false },
  COMMAND_REQUIRED: { exit: 2, retryable: false },
  INTERNAL: { exit: 1, retryable: false },
  UNVERIFIABLE: { exit: 1, retryable: false },
  INPUT_INVALID: { exit: 2, retryable: false },
  INPUT_CONFLICT: { exit: 2, retryable: false },
  INPUT_TOO_LARGE: { exit: 2, retryable: false },
  BATCH_INCOMPLETE: { exit: 1, retryable: false },
  PLAN_STALE: { exit: 2, retryable: false },
  OPERATION_REUSED: { exit: 2, retryable: false },
  CURSOR_INVALID: { exit: 2, retryable: false },
};

/**
 * The thirteenth core code, for a tool that declares exactly 1.2 (spec 15.7, 8.3.2 of the 1.2 text): `STOPPED_MIDWAY`, a
 * command that works in steps stopped after a step made effects, because a later step met what the command refuses
 * before its work. Its `reason` is that refusal's code alone, an exit-2 code the tool registers. Core only in a
 * document that declares 1.2: in an earlier one the code is the tool's own, and in 1.3 it is no code at all (it ends in
 * no condition, 7.2.3).
 */
export const RESERVED_AT_1_2: Readonly<Record<string, ReservedRow>> = {
  STOPPED_MIDWAY: { exit: 1, retryable: false },
};

/** The core codes of a tool that declares `minor`, with their exit and retryability. */
export const reservedCodes = (minor: ContractMinor): Readonly<Record<string, ReservedRow>> =>
  minor === "1.2" ? { ...RESERVED, ...RESERVED_AT_1_2 } : RESERVED;

/**
 * What a registry of a tool that declares `minor` gets wrong about the reserved codes (spec 7.3.1, Annex S2 rule 14): a
 * reserved code registered with another exit or retryability; and, for a tool that declares exactly 1.2, a `STOPPED_MIDWAY`
 * reason that is not the name of an exit-2 code the registry holds (8.3.2: the reason is the stopping refusal's code).
 * Empty: none.
 */
export const reservedRegistryProblems = (
  minor: ContractMinor,
  entries: ReadonlyArray<RegistryEntry>,
): ReadonlyArray<string> => {
  const reserved = reservedCodes(minor);
  const byCode = new Map(entries.map((entry) => [entry.code, entry]));
  return entries.flatMap((entry) => {
    const row = Object.hasOwn(reserved, entry.code) ? reserved[entry.code] : undefined;
    const shape =
      row !== undefined && (row.exit !== entry.exit || row.retryable !== entry.retryable)
        ? [
            `reserved ${entry.code} is registered with exit ${entry.exit} and retryable ${entry.retryable}, not ${row.exit} and ${row.retryable}`,
          ]
        : [];
    const stops = minor === "1.2" && entry.code === "STOPPED_MIDWAY";
    const reasons = stops
      ? (entry.reasons ?? []).flatMap(({ reason }) =>
          byCode.get(reason)?.exit === 2
            ? []
            : [
                `the STOPPED_MIDWAY reason ${reason} is not an exit-2 code of the registry (spec 8.3.2)`,
              ],
        )
      : [];
    return [...shape, ...reasons];
  });
};

/**
 * What a registry of a tool that declares `minor` gets wrong about code names (spec 7.2.3; none below 1.3, which holds a
 * tool's own codes to no naming rule): every code is a core code (7.3.1) with its core exit and retryability, or follows
 * the grammar of 7.2.1 (`<SUBJECT>_<CONDITION>`) and has its condition's exit and retryability, except that a `FAILED`,
 * `INCOMPLETE` or `TIMEOUT` code may be registered either way. An own code never takes a core code's name, so a core name
 * at another exit or retryability is refused. `STOPPED_MIDWAY` fails: it ends in no condition. Whether a subject is a
 * noun is the author's judgement (approaches/implementation.md §7). Empty: none.
 */
export const codeNameProblems = (
  minor: ContractMinor,
  entries: ReadonlyArray<RegistryEntry>,
): ReadonlyArray<string> =>
  !declaresAtLeast(minor, "1.3")
    ? []
    : entries.flatMap((entry) => {
        const core = Object.hasOwn(RESERVED, entry.code) ? RESERVED[entry.code] : undefined;
        if (core !== undefined)
          return core.exit === entry.exit && core.retryable === entry.retryable
            ? []
            : [
                `reserved ${entry.code} is registered with exit ${entry.exit} and retryable ${entry.retryable}, not ${core.exit} and ${core.retryable}`,
              ];
        const condition = conditionOf(entry.code);
        if (condition === undefined)
          return [
            `code ${entry.code} is neither a core code nor <SUBJECT>_<CONDITION> (spec 7.2.3): it ends in none of the fifteen conditions after a non-empty subject`,
          ];
        const row = CONDITIONS[condition];
        return [
          ...(entry.exit === row.exit
            ? []
            : [
                `code ${entry.code} is registered with exit ${entry.exit}, but its condition ${condition} fixes exit ${row.exit} (spec 7.2.3)`,
              ]),
          ...(entry.retryable === row.retryable || RETRYABLE_EITHER_WAY.includes(condition)
            ? []
            : [
                `code ${entry.code} is registered retryable ${entry.retryable}, but its condition ${condition} fixes ${row.retryable} (spec 7.2.3)`,
              ]),
        ];
      });
