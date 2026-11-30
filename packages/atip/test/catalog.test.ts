/**
 * The catalog `defineTool` derives for acme equals the reference catalog of examples/2/core: every `schema` answer
 * (`schema-<kind>-acme[.<selector>].json`) is what acme's `schema` operation answers on the CLI for that selector.
 */
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { sortedJson } from "../src/json.ts";
import { acme } from "./acme.ts";

const CORE = new URL("../../../examples/2/core/", import.meta.url);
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

const files = readdirSync(CORE).filter((name) => /^schema-[a-z]+-acme(\.[^.]+)?\.json$/.test(name) && name !== "schema-tree-acme.search.json");

test.each(files)("%s", async (name) => {
  const [, kind, selector] = /^schema-([a-z]+)-acme(?:\.([^.]+))?\.json$/.exec(name) as RegExpExecArray;
  const answer = await acme().handle("cli", { operation: "schema", arguments: SELECTOR[kind as string]?.(selector ?? "") ?? {} });
  expect(answer.kind).toBe("envelope");
  const expected: unknown = JSON.parse(readFileSync(new URL(name, CORE), "utf8"));
  expect(sortedJson(answer.kind === "envelope" ? answer.envelope : undefined)).toBe(sortedJson(expected));
});
