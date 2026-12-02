/**
 * The check of one argument value against its property in the derived `Input` schema (ATIP-0019 3.1): the keywords a
 * value type and a domain can hold (ATIP-0020 2). Returns why the value fails, as the end of a sentence that starts with
 * the argument's name (`must be an integer`), or nothing when it passes. Annotations (`format`, `description`, …)
 * assert nothing.
 */
import { isJsonObject, type Json, type JsonObject, sameJson } from "./json.ts";

const article = (type: string): string =>
  ({ integer: "an integer", number: "a number", string: "a string", boolean: "true or false", object: "an object", array: "a list", null: "null" })[
    type
  ] ?? type;

const typeOf = (value: Json): string =>
  value === null
    ? "null"
    : Array.isArray(value)
      ? "array"
      : typeof value === "number"
        ? Number.isInteger(value)
          ? "integer"
          : "number"
        : typeof value;

const patterns = new Map<string, RegExp>();

export const checkValue = (value: Json, schema: JsonObject): string | undefined => {
  const type = schema["type"];
  if (type !== undefined) {
    const types = (Array.isArray(type) ? type : [type]) as ReadonlyArray<string>;
    const actual = typeOf(value);
    if (!types.includes(actual) && !(actual === "integer" && types.includes("number")))
      return `must be ${types.map(article).join(" or ")}`;
  }
  const choices = schema["enum"];
  if (Array.isArray(choices) && !choices.some((choice) => sameJson(choice, value)))
    return `must be one of ${choices.map((choice) => (typeof choice === "string" ? choice : JSON.stringify(choice))).join(", ")}`;
  if (Object.hasOwn(schema, "const") && !sameJson(schema["const"], value)) return `must be ${JSON.stringify(schema["const"])}`;
  if (typeof value === "number") {
    const { minimum, maximum, exclusiveMinimum, exclusiveMaximum, multipleOf } = schema;
    if (typeof minimum === "number" && value < minimum) return `must be at least ${minimum}`;
    if (typeof maximum === "number" && value > maximum) return `must be at most ${maximum}`;
    if (typeof exclusiveMinimum === "number" && value <= exclusiveMinimum) return `must be more than ${exclusiveMinimum}`;
    if (typeof exclusiveMaximum === "number" && value >= exclusiveMaximum) return `must be less than ${exclusiveMaximum}`;
    if (typeof multipleOf === "number" && !Number.isInteger(value / multipleOf)) return `must be a multiple of ${multipleOf}`;
  }
  if (typeof value === "string") {
    const length = [...value].length;
    const { minLength, maxLength, pattern } = schema;
    if (typeof minLength === "number" && length < minLength)
      return minLength === 1 ? "must not be empty" : `must be at least ${minLength} characters`;
    if (typeof maxLength === "number" && length > maxLength) return `must be at most ${maxLength} characters`;
    if (typeof pattern === "string") {
      let regex = patterns.get(pattern);
      if (regex === undefined) {
        regex = new RegExp(pattern, "u");
        patterns.set(pattern, regex);
      }
      if (!regex.test(value)) return `must match ${pattern}`;
    }
  }
  if (Array.isArray(value)) {
    const { minItems, maxItems, items } = schema;
    if (typeof minItems === "number" && value.length < minItems)
      return minItems === 1 ? "must be a non-empty list" : `must hold at least ${minItems} items`;
    if (typeof maxItems === "number" && value.length > maxItems) return `must hold at most ${maxItems} items`;
    if (isJsonObject(items))
      for (const [index, element] of value.entries()) {
        const why = checkValue(element, items);
        if (why !== undefined) return `[${index}] ${why}`;
      }
  }
  if (isJsonObject(value)) {
    const properties = isJsonObject(schema["properties"]) ? schema["properties"] : {};
    const required = schema["required"];
    if (Array.isArray(required))
      for (const name of required) if (typeof name === "string" && !Object.hasOwn(value, name)) return `must have ${name}`;
    for (const [name, member] of Object.entries(value)) {
      const own = properties[name];
      const rule = own ?? schema["additionalProperties"];
      if (rule === false) return `must not have ${name}`;
      if (isJsonObject(rule)) {
        const why = checkValue(member, rule);
        if (why !== undefined) return `.${name} ${why}`;
      }
    }
  }
  return undefined;
};
