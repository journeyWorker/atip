/**
 * `defineTool`: a tool's collections, operations, errors, warnings and guides become its catalog, its registries and
 * the transport-free `handle`; the three adapters (`runCli`, `fetchHandler`, `mcpHandler`) serve that one core.
 */
import { buildCatalog, type Binding, type Catalog, projectCatalog, type ToolSpec, toolsList } from "./catalog.ts";
import { ToolFailure } from "./codes.ts";
import { type Answer_, type Core, handle, handleBatch, type IdempotencyStore, type Request, type RequestContext, validate } from "./core.ts";
import type { JsonObject } from "./json.ts";
import { openApi } from "./openapi.ts";

export interface ToolOptions extends ToolSpec {
  /** Where idempotency keys are kept (ATIP-0043 1); required when an operation takes `idempotencyKey`. */
  readonly idempotency?: IdempotencyStore;
}

/** A defined tool. */
export interface Tool {
  readonly name: string;
  readonly version: string;
  readonly core: Core;
  /** The catalog a binding serves (ATIP-0025 2.1); an MCP server over stdio shares the caller's files. */
  catalog(binding: Binding, stdio?: boolean): Catalog;
  /** One request on a binding (ATIP-0024 1.1): one envelope, or a stream of lines. */
  handle(binding: Binding, request: Request, context?: RequestContext & { readonly stdio?: boolean }): Promise<Answer_>;
  /** A CLI batch (binding-cli 7.5). */
  handleBatch(operation: string, items: ReadonlyArray<unknown>, context?: RequestContext): Promise<JsonObject>;
  /** The OpenAPI 3.2.1 document of the HTTP catalog (binding-http 5.2). */
  openApi(): JsonObject;
  /** The MCP `tools/list` entries: the effect tools `read`, `write` and `destructive` that have an operation, each with an `enum` of them (ATIP-0040 4.1). The tool serves one tree to every caller, so the list is `public`. */
  toolsList(stdio?: boolean): ReadonlyArray<JsonObject>;
}

/**
 * The tool (core 3): builds the CLI catalog and checks it (every example is a valid input of its operation, every
 * monitor a read operation with `wait` and `timeout`, an idempotency store when a key is offered). Throws on what the
 * catalog cannot say.
 */
export const defineTool = (options: ToolOptions): Tool => {
  const catalog = buildCatalog(options);
  const registry = new Map(catalog.errors.map((entry) => [entry.code, entry]));
  const core: Core = { catalog, registry, ...(options.idempotency === undefined ? {} : { idempotency: options.idempotency }) };
  for (const [id, operation] of catalog.operations) {
    const definition = operation.definition;
    if (definition === undefined) continue;
    for (const [index, example] of definition.spec.examples.entries()) {
      const checked = validate(catalog, operation, example);
      if (checked instanceof ToolFailure)
        throw new Error(`${id}: example ${index} is not a valid input: ${checked.details.message} (ATIP-0022 7 rule 11)`);
    }
    const monitor = definition.spec.async?.monitor;
    if (monitor !== undefined) {
      const target = catalog.operations.get(monitor);
      const names = target?.arguments.map((argument) => argument.name) ?? [];
      if (target === undefined || target.document["effect"] !== "read" || !names.includes("wait") || !names.includes("timeout"))
        throw new Error(`${id}: async.monitor ${monitor} is a read operation of the tool with wait and timeout (ATIP-0044 1.1)`);
      const demanded = target.arguments.filter((argument) => argument.required === true && argument.name !== "id").map((argument) => argument.name);
      if (demanded.length > 0)
        throw new Error(`${id}: async.monitor ${monitor} requires ${demanded.join(", ")}; a monitor is called with the work's id alone (ATIP-0044 1.1)`);
    }
    if (options.idempotency === undefined && operation.arguments.some((argument) => argument.name === "idempotencyKey"))
      throw new Error(`${id} takes idempotencyKey: give defineTool an idempotency store (ATIP-0043 1)`);
    for (const code of (operation.document["errors"] as ReadonlyArray<string> | undefined) ?? [])
      if (!registry.has(code)) throw new Error(`${id}: ${code} is in no registry`);
    // the inspection step of an unknown outcome names a read operation of the tool (ATIP-0043 1 step 5), checked on the
    // operation's examples
    const inspect = definition.spec.reconciliation?.inspect;
    if (inspect !== undefined)
      for (const example of definition.spec.examples) {
        const decoded = validate(catalog, operation, example);
        if (decoded instanceof ToolFailure) continue;
        const step = inspect(decoded.values);
        if (catalog.operations.get(step.operation)?.document["effect"] !== "read")
          throw new Error(`${id}: reconciliation.inspect names ${step.operation}, which is no read operation of the tool (ATIP-0043 1 step 5)`);
      }
  }
  const catalogs = new Map<string, Catalog>();
  const catalogOf = (binding: Binding, stdio = false): Catalog => {
    const key = `${binding}:${stdio}`;
    let found = catalogs.get(key);
    if (found === undefined) {
      found = projectCatalog(catalog, binding, stdio);
      catalogs.set(key, found);
    }
    return found;
  };
  return {
    name: options.name,
    version: options.version,
    core,
    catalog: catalogOf,
    handle: (binding, request, context = {}) => handle(core, catalogOf(binding, context.stdio ?? false), request, context),
    handleBatch: (operation, items, context = {}) => handleBatch(core, catalog, operation, items, context),
    openApi: () => openApi(catalogOf("http")),
    toolsList: (stdio = false) => toolsList(catalogOf("mcp", stdio)),
  };
};
