/**
 * Rendering a step `{operation, arguments}` of `meta.next` or `error.hint` into a request of each binding (Table T9),
 * for a caller or a test that follows a step: CLI argv (binding-cli 7.4), an HTTP request (binding-http 3.3), and an MCP
 * `tools/call` through the tool of the operation's effect (binding-mcp).
 */
import type { Catalog, McpTool } from "./catalog.ts";
import type { JsonObject } from "./json.ts";
import { CONTROL_ARGUMENTS } from "./operation.ts";

/** A step to render. */
export interface StepLike {
  readonly operation: string;
  readonly arguments?: JsonObject;
}

const kebab = (name: string) => name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** The argv after the tool name: the id's words, the control arguments as flags, the rest as `--input`, then `--json`. */
export const renderCliStep = (step: StepLike): ReadonlyArray<string> => {
  const args = step.arguments ?? {};
  const argv = step.operation.split("_");
  for (const name of CONTROL_ARGUMENTS) {
    if (!Object.hasOwn(args, name)) continue;
    const value = args[name];
    if (value === true) argv.push(`--${kebab(name)}`);
    else if (value !== false) argv.push(`--${kebab(name)}=${Array.isArray(value) ? value.join(",") : String(value)}`);
  }
  const rest = Object.fromEntries(Object.entries(args).filter(([name]) => !(CONTROL_ARGUMENTS as ReadonlyArray<string>).includes(name)));
  if (Object.keys(rest).length > 0) argv.push(`--input=${JSON.stringify(rest)}`);
  argv.push("--json");
  return argv;
};

/** The HTTP request: `POST {base}/<words joined by "/">` with the arguments as the JSON body. */
export const renderHttpStep = (
  step: StepLike,
  base = "",
): { readonly method: "POST"; readonly path: string; readonly body: JsonObject } => ({
  method: "POST",
  path: `${base}/${step.operation.split("_").join("/")}`,
  body: step.arguments ?? {},
});

/**
 * The MCP `tools/call` params: the tool named by the operation's effect in `catalog`, with `{operation, arguments}`.
 * Throws for an operation the catalog does not have.
 */
export const renderMcpStep = (
  catalog: Catalog,
  step: StepLike,
): { readonly name: McpTool; readonly arguments: { readonly operation: string; readonly arguments: JsonObject } } => {
  const operation = catalog.operations.get(step.operation);
  if (operation === undefined) throw new Error(`${step.operation} is no operation of the catalog`);
  return {
    name: operation.document["effect"] as McpTool,
    arguments: { operation: step.operation, arguments: step.arguments ?? {} },
  };
};
