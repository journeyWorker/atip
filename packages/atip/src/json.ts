/**
 * JSON values as the protocol's documents hold them, and the few operations on them every module needs: equality
 * independent of member order, RFC 6901 pointers, and the compact text every binding prints (core 5).
 */

/** A JSON value. */
export type Json = null | boolean | number | string | ReadonlyArray<Json> | { readonly [key: string]: Json };

/** A JSON object. */
export type JsonObject = { readonly [key: string]: Json };

/** A JSON Schema (draft 2020-12) as a JSON object. */
export type JsonSchema = JsonObject;

export const isJsonObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Whether `value` is a JSON value: null, a boolean, a finite number, a string, or an array or plain object of them. */
export const isJson = (value: unknown): value is Json => {
  if (value === null || typeof value === "boolean" || typeof value === "string") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJson);
  if (typeof value !== "object") return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return (prototype === Object.prototype || prototype === null) && Object.values(value).every(isJson);
};

/** A JSON value's text with the members of every object in name order: two values are equal when their keys are. */
export const sortedJson = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(sortedJson).join(",")}]`;
  if (isJsonObject(value))
    return `{${Object.keys(value)
      .toSorted()
      .map((key) => `${JSON.stringify(key)}:${sortedJson(value[key])}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "null";
};

/** Whether two JSON values are equal, member order aside. */
export const sameJson = (a: unknown, b: unknown): boolean => sortedJson(a) === sortedJson(b);

/** The compact text of a document (core 5: no white space outside strings). */
export const compact = (value: unknown): string => JSON.stringify(value);

/** One RFC 6901 reference token, escaped. */
export const pointerToken = (token: string | number): string =>
  String(token).replaceAll("~", "~0").replaceAll("/", "~1");

/** The RFC 6901 pointer of a path of tokens (`[]` is `""`, the whole document). */
export const pointer = (...tokens: ReadonlyArray<string | number>): string =>
  tokens.map((token) => `/${pointerToken(token)}`).join("");

/** The tokens of an RFC 6901 pointer, unescaped. */
export const pointerTokens = (value: string): ReadonlyArray<string> =>
  value === "" ? [] : value.slice(1).split("/").map((token) => token.replaceAll("~1", "/").replaceAll("~0", "~"));

/** `object` without the members `keys` names. */
export const omitKeys = <T extends JsonObject>(object: T, keys: ReadonlyArray<string>): JsonObject =>
  Object.fromEntries(Object.entries(object).filter(([key]) => !keys.includes(key)));
