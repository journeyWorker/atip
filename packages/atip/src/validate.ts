/**
 * `@journeykit/atip/validate`: validation against the atip/1 wire shapes (wire.ts, the zod form of the specification's
 * `schema/*.schema.json`), for a tool's test suite: every envelope, every `schema` answer, every error and warning
 * registry row, every guide, every batch report. Each function returns why its value is not of the shape, one line per
 * problem (`/pointer message`), or nothing when it is.
 */
import { Wire, wireProblems } from "./wire.ts";

/** Why a printed document is not an atip/1 envelope (empty: it is one). */
export const envelopeProblems = (document: unknown): ReadonlyArray<string> =>
  wireProblems(Wire.envelope, document);

/** Why a registry row is not an atip/1 error registry entry (empty: it is one). */
export const registryEntryProblems = (row: unknown): ReadonlyArray<string> =>
  wireProblems(Wire.registryEntry, row);

/** Why a row is not an atip/1 warning registry entry (empty: it is one). */
export const warningEntryProblems = (row: unknown): ReadonlyArray<string> =>
  wireProblems(Wire.warningEntry, row);

/** Why a `skills show --json` answer's `data` is not an atip/1 guide (empty: it is one; spec 14). */
export const guideProblems = (data: unknown): ReadonlyArray<string> =>
  wireProblems(Wire.guide, data);

/** Why a printed `schema` answer (its whole envelope) is not an atip/1 self-description (empty: it is one; spec 9). */
export const schemaAnswerProblems = (document: unknown): ReadonlyArray<string> =>
  wireProblems(Wire.schemaAnswer, document);

/** Why a batch output's `data` is not an atip/1 batch report (empty: it is one; spec 10.11). */
export const batchReportProblems = (data: unknown): ReadonlyArray<string> =>
  wireProblems(Wire.batchReport, data);
