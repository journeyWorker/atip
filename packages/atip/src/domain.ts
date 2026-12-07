/**
 * The domain profile of ATIP-0020: which keywords a domain of each value type takes (ATIP-0020 2), the I-Regexp form of a pattern
 * (ATIP-0020 3) and the safe bounds of an integer (ATIP-0019 2). `defineTool` refuses an argument whose domain leaves it, whatever schema
 * library derived the domain, so that every catalog a tool serves is one a caller can check locally.
 */
import { isJsonObject, type JsonObject } from "./json.ts";
import { SAFE_INTEGER, type ValueType } from "./operation.ts";

const NUMERIC = ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf"];
const STRING = ["minLength", "maxLength", "pattern"];
const STRUCTURAL = [
  "type",
  "enum",
  "const",
  "properties",
  "required",
  "additionalProperties",
  "items",
];
const ANNOTATIONS = ["title", "description", "$comment", "format"];

const PROFILE: Readonly<Record<ValueType, ReadonlyArray<string>>> = {
  integer: NUMERIC,
  number: NUMERIC,
  string: STRING,
  path: STRING,
  json: [...NUMERIC, ...STRING, ...STRUCTURAL],
  boolean: [],
  enum: [],
};

/** The keyword order of a domain, so that one domain is one text whatever library wrote it (format before bounds). */
const ORDER = ["format", ...NUMERIC, ...STRING, "title", "description", "$comment"];
const rank = (key: string): number => (ORDER.includes(key) ? ORDER.indexOf(key) : ORDER.length);

/** A domain of a scalar value type with its keywords in the one order; a `json` domain stands as written. */
export const orderedDomain = (valueType: ValueType, domain: JsonObject): JsonObject =>
  valueType === "json"
    ? domain
    : Object.fromEntries(Object.entries(domain).toSorted(([a], [b]) => rank(a) - rank(b)));

const SINGLE_ESCAPES = new Set([
  "(",
  ")",
  "*",
  "+",
  "-",
  ".",
  "?",
  "[",
  "\\",
  "]",
  "^",
  "n",
  "r",
  "t",
  "{",
  "|",
  "}",
]);
const CATEGORY = /^(L[lmotu]?|M[cen]?|N[dlo]?|P[cdefios]?|Z[lps]?|S[ckmo]?|C[cfno]?)$/;

class PatternProblem extends Error {}

/**
 * Why the body of a domain pattern leaves the I-Regexp syntax (RFC 9485) with the restrictions of ATIP-0020 3: no `|`
 * outside parentheses, no `.`, `^` or `$` outside a character class, no `\-` outside a class, no `&&` or `~~` inside
 * one; besides the general categories, the one binary property `White_Space`. `undefined` when it keeps to it.
 */
const patternBodyProblem = (body: string): string | undefined => {
  const cps = [...body];
  let i = 0;
  const fail = (what: string): never => {
    throw new PatternProblem(`${what} at offset ${i}`);
  };
  const isCategory = (): boolean => cps[i] === "\\" && (cps[i + 1] === "p" || cps[i + 1] === "P");
  const escape = (inClass: boolean): void => {
    if (isCategory()) {
      if (cps[i + 2] !== "{") fail("\\p without {");
      const end = cps.indexOf("}", i + 3);
      if (end < 0) fail("unclosed \\p{");
      const name = cps.slice(i + 3, end).join("");
      if (name !== "White_Space" && !CATEGORY.test(name)) fail(`unknown category ${name}`);
      i = end + 1;
      return;
    }
    const c = cps[i + 1];
    if (c === undefined || !SINGLE_ESCAPES.has(c)) fail(`escape \\${c ?? ""} is not I-Regexp`);
    if (c === "-" && !inClass) fail("\\- outside a character class");
    i += 2;
  };
  const classChar = (): boolean => {
    const c = cps[i];
    if (c === "\\") {
      escape(true);
      return true;
    }
    if (c === undefined || c === "-" || c === "[" || c === "]") return false;
    if ((c === "&" || c === "~") && cps[i + 1] === c)
      fail(`${c}${c} in a character class (a set operation in Rust)`);
    i++;
    return true;
  };
  const charClass = (): void => {
    i++;
    if (cps[i] === "^") i++;
    let items = 0;
    if (cps[i] === "-") {
      i++;
      items++;
    }
    while (cps[i] !== "]") {
      if (cps[i] === undefined) fail("unclosed [");
      if (isCategory()) escape(true);
      else if (cps[i] === "-" && cps[i + 1] === "]") i++;
      else {
        if (!classChar()) fail(`${cps[i]} in a character class`);
        if (cps[i] === "-" && cps[i + 1] !== "]") {
          i++;
          if (isCategory() || !classChar()) fail("bad range");
        }
      }
      items++;
    }
    if (items === 0) fail("empty character class");
    i++;
  };
  const digits = (): void => {
    if (!/[0-9]/.test(cps[i] ?? "")) fail("quantifier without digits");
    while (/[0-9]/.test(cps[i] ?? "")) i++;
  };
  const quantifier = (): void => {
    const c = cps[i];
    if (c === "*" || c === "+" || c === "?") i++;
    else if (c === "{") {
      i++;
      digits();
      if (cps[i] === ",") {
        i++;
        if (/[0-9]/.test(cps[i] ?? "")) digits();
      }
      if (cps[i] !== "}") fail("unclosed {");
      i++;
    }
  };
  const branch = (depth: number): void => {
    while (i < cps.length && cps[i] !== "|" && cps[i] !== ")") {
      const c = cps[i] as string;
      if (c === "(") {
        i++;
        alternatives(depth + 1);
        if (cps[i] !== ")") fail("unclosed (");
        i++;
      } else if (c === "[") charClass();
      else if (c === "\\") escape(false);
      else if (c === ".") fail(". outside a character class");
      else if (c === "^" || c === "$") fail(`${c} outside a character class`);
      else if ("*+?{}]".includes(c)) fail(`${c} without an atom`);
      else i++;
      quantifier();
    }
  };
  const alternatives = (depth: number): void => {
    branch(depth);
    while (cps[i] === "|") {
      if (depth === 0) fail("| outside parentheses");
      i++;
      branch(depth);
    }
  };
  try {
    alternatives(0);
    if (i < cps.length) fail(`unmatched ${cps[i]}`);
  } catch (error) {
    if (error instanceof PatternProblem) return error.message;
    throw error;
  }
  return undefined;
};

/** Why a domain leaves the profile of its value type (ATIP-0020 2 and 3, ATIP-0019 2), or `undefined`. */
export const domainProblem = (
  valueType: ValueType,
  domain: JsonObject,
  nested = false,
): string | undefined => {
  for (const [key, value] of Object.entries(domain)) {
    if (ANNOTATIONS.includes(key)) continue;
    if (!PROFILE[valueType].includes(key))
      return `the domain keyword ${key} is outside the profile of a ${valueType} argument (ATIP-0020 2)`;
    if (key === "pattern") {
      const pattern = String(value);
      const body =
        pattern.length >= 2 && pattern.startsWith("^") && pattern.endsWith("$")
          ? pattern.slice(1, -1)
          : undefined;
      const problem = body === undefined ? "is not ^…$" : patternBodyProblem(body);
      if (problem !== undefined) return `the pattern ${pattern} ${problem} (ATIP-0020 3)`;
    }
    if (NUMERIC.includes(key) && (typeof value !== "number" || !Number.isFinite(value)))
      return `${key} is no finite number (ATIP-0019 2)`;
    if (key === "multipleOf" && !((value as number) > 0))
      return "multipleOf is positive (ATIP-0020 2)";
    if (
      valueType === "integer" &&
      NUMERIC.includes(key) &&
      key !== "multipleOf" &&
      Math.abs(value as number) > SAFE_INTEGER
    )
      return `the integer bound ${key} ${String(value)} is outside ±(2^53-1) (ATIP-0019 2)`;
    if (
      (key === "enum" || key === "const") &&
      [value].flat().some((item) => typeof item === "object" && item !== null)
    )
      return `${key} takes scalar values only (ATIP-0020 2)`;
    if (valueType === "json" && !nested && key === "properties" && isJsonObject(value))
      for (const child of Object.values(value)) {
        const problem = isJsonObject(child) ? domainProblem("json", child, true) : undefined;
        if (problem !== undefined) return problem;
      }
    if (
      valueType === "json" &&
      (key === "items" || key === "additionalProperties") &&
      isJsonObject(value)
    ) {
      const problem = domainProblem("json", value, true);
      if (problem !== undefined) return problem;
    }
  }
  return undefined;
};
