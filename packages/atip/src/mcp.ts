/**
 * The MCP binding (binding-mcp): three MCP tools named by effect, `read`, `write` and `destructive`, each taking
 * `{operation, arguments}` and serving only the operations of its effect; `tools/list` is those three, the same for
 * every ATIP tool, and discovery is `read` with `{"operation": "schema"}`. A call answers the envelope in
 * `structuredContent` and as compact JSON text, `isError` from `ok`; an operation called through another effect's tool
 * is refused with `INPUT_INVALID`, reason `WRONG_TOOL`. When the caller gives a `progressToken`, each stream event is
 * one `notifications/progress`. The JSON-RPC 2.0 framing is the few methods this needs in MCP `2026-07-28`, the one
 * revision the binding speaks: every request carries its protocol version and the client's capabilities in `_meta`
 * (a request without them, an `initialize` among them, is `-32602`; another version is `-32022`), and the server answers
 * `server/discover` (with the server's info in `_meta`), `tools/list` and `tools/call`, each result with
 * `resultType: "complete"`. `serveStdio` runs it over newline-delimited stdin and stdout.
 */
import { type CatalogOperation, MCP_TOOLS, type McpTool } from "./catalog.ts";
import type { FailureDetails } from "./codes.ts";
import { failureEnvelope, failureOf, tooLarge, unresolved } from "./core.ts";
import { compact, isJsonObject, type Json, type JsonObject } from "./json.ts";
import type { Tool } from "./tool.ts";

/** The MCP revision the binding speaks (binding-mcp 1.2). */
const MCP_REVISION = "2026-07-28";
/** The `_meta` keys MCP requires on every request (binding-mcp 2.3.1). */
const VERSION_KEY = "io.modelcontextprotocol/protocolVersion";
const CAPABILITIES_KEY = "io.modelcontextprotocol/clientCapabilities";
/** The JSON-RPC error of a version the server does not speak (MCP: UnsupportedProtocolVersionError). */
const UNSUPPORTED_PROTOCOL_VERSION = -32022;
/** How long a client may keep the fixed `tools/list`: one day (binding-mcp 5.2.1). */
const TOOLS_LIST_TTL_MS = 86_400_000;
/** How long a client may keep the `server/discover` result: a minute, as long as HTTP discovery by default. */
const DISCOVER_TTL_MS = 60_000;

export interface McpHandlerOptions {
  /** The server shares the caller's file system (stdio): operations with a `path` argument are served (core 12.2.2). */
  readonly stdio?: boolean;
  /** The authenticated caller of the connection, when the transport has one. */
  readonly caller?: string;
}

/** A JSON-RPC message the server sends: a response, or a notification before it. */
export type JsonRpcMessage = JsonObject;

export interface McpHandler {
  /**
   * Answers one JSON-RPC message (a parsed object, or the text of one): the response, or `undefined` for a notification.
   * `notify` receives the `notifications/progress` of a stream before the response.
   */
  handle(message: unknown, notify?: (notification: JsonRpcMessage) => void): Promise<JsonRpcMessage | undefined>;
  /** Serves newline-delimited JSON-RPC on a readable and a writer (MCP stdio transport). */
  serveStdio(input: AsyncIterable<Uint8Array | string>, write: (line: string) => void): Promise<void>;
}

const rpcError = (id: Json, code: number, message: string, data?: Json): JsonRpcMessage => ({
  jsonrpc: "2.0",
  id,
  error: { code, message, ...(data === undefined ? {} : { data }) },
});

/** The MCP server of a tool. */
export const mcpHandler = (tool: Tool, options: McpHandlerOptions = {}): McpHandler => {
  const stdio = options.stdio ?? false;
  const catalog = tool.catalog("mcp", stdio);
  const level = catalog.level;
  const instructions = `${tool.name}: call the tool \`read\` with {"operation":"schema"} to learn every operation, argument and error${
    level === "L2" ? `; the guides are \`read\` with {"operation":"skills.list"} and {"operation":"skills.get"}` : ""
  }. Every answer is one envelope in structuredContent.`;
  /** What the server offers (binding-mcp 5.1.4): the three tools, which never change. */
  const capabilities: JsonObject = { tools: {} };
  const discover = { operation: "schema", arguments: {} };
  const refusal = (operation: string | undefined, schemaVersion: string, code: string, details: FailureDetails) =>
    failureEnvelope(tool.core, operation, schemaVersion, failureOf(code, details));
  /** A result (binding-mcp 3.1): `resultType: "complete"`. */
  const answer = (id: Json, result: JsonObject): JsonRpcMessage => ({ jsonrpc: "2.0", id, result: { resultType: "complete", ...result } });
  const result = (id: Json, envelope: JsonObject): JsonRpcMessage =>
    answer(id, { content: [{ type: "text", text: compact(envelope) }], structuredContent: envelope, isError: envelope["ok"] !== true });
  /** The version of the output a request of `operation` answers with (core 5.8): its first output's. */
  const versionOf = (operation: CatalogOperation): string => {
    const output = (operation.document["outputs"] as ReadonlyArray<JsonObject>)[0];
    return typeof output?.["schemaVersion"] === "string" ? output["schemaVersion"] : "1.0";
  };
  /** A `tools/call`, resolved in the order of binding-mcp 2.1.2: the tool, the operation, its effect, the size, the document. */
  const call = async (id: Json, params: JsonObject, notify: (notification: JsonRpcMessage) => void): Promise<JsonRpcMessage> => {
    const name = params["name"];
    if (typeof name !== "string" || !(MCP_TOOLS as ReadonlyArray<string>).includes(name))
      return rpcError(
        id,
        -32602,
        `Unknown tool: ${String(name)}`,
        refusal(undefined, "1.0", "OPERATION_NOT_FOUND", {
          message: `no MCP tool ${String(name)}: the tools are read, write and destructive`,
          expected: MCP_TOOLS,
          hint: { text: "call read with the operation schema to discover the operations", ...discover },
        }),
      );
    const input = isJsonObject(params["arguments"]) ? params["arguments"] : {};
    const operationId = input["operation"];
    if (typeof operationId !== "string")
      return result(
        id,
        refusal(
          undefined,
          "1.0",
          "INPUT_INVALID",
          operationId === undefined
            ? { message: "operation is required", reason: "MISSING_ARGUMENT", field: "/operation" }
            : { message: "operation must be a string", reason: "INVALID_VALUE", field: "/operation", received: operationId },
        ),
      );
    const operation = catalog.operations.get(operationId);
    if (operation === undefined) return result(id, unresolved(tool.core, catalog, operationId));
    const given = input["arguments"];
    // the wrong tool is refused before the arguments are read: the hint repeats them as given (2.1.3)
    const effect = operation.document["effect"] as McpTool;
    if (effect !== name)
      return result(
        id,
        refusal(operationId, versionOf(operation), "INPUT_INVALID", {
          message: `${operationId} has effect ${effect}: call it through the ${effect} tool`,
          reason: "WRONG_TOOL",
          field: "/operation",
          hint: { text: `call it through the ${effect} tool`, operation: operationId, arguments: isJsonObject(given) ? given : {} },
        }),
      );
    // the size, once the operation resolved and before the input document is read (2.1.2 step 5)
    const large = tooLarge(tool.core, operation, new TextEncoder().encode(compact(given ?? {})).length);
    if (large !== undefined)
      return result(
        id,
        refusal(operationId, versionOf(operation), "INPUT_TOO_LARGE", { message: "the arguments are over input.maxBytes", reason: "TOO_MANY_BYTES", field: "" }),
      );
    // only an omitted `arguments` is the empty input document (2.2.1); any other value that is not an object is refused
    if (given !== undefined && !isJsonObject(given))
      return result(
        id,
        refusal(operationId, versionOf(operation), "INPUT_INVALID", {
          message: "arguments is not an object",
          reason: "NOT_OBJECT",
          field: "/arguments",
          ...(given === null ? {} : { received: given }),
        }),
      );
    const meta = isJsonObject(params["_meta"]) ? params["_meta"] : {};
    const token = meta["progressToken"];
    // one `notifications/progress` per stream event or wait report, only for a caller that gave a token (6.2, 7.1)
    let count = 0;
    const progress = (message: string) => {
      if (typeof token === "string" || typeof token === "number")
        notify({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: token, progress: ++count, message } });
    };
    const answered = await tool.handle(
      "mcp",
      { operation: operationId, arguments: given ?? {} },
      { stdio, progress, ...(options.caller === undefined ? {} : { caller: options.caller }) },
    );
    if (answered.kind === "envelope") return result(id, answered.envelope);
    let last: JsonObject = {};
    for await (const line of answered.lines) {
      last = line;
      if (line["type"] === "event") progress(compact(line["data"]));
    }
    return result(id, last["result"] as JsonObject);
  };
  const handle: McpHandler["handle"] = async (message, notify = () => {}) => {
    let parsed: unknown = message;
    if (typeof message === "string") {
      try {
        parsed = JSON.parse(message);
      } catch {
        return rpcError(null, -32700, "Parse error");
      }
    }
    if (!isJsonObject(parsed) || parsed["jsonrpc"] !== "2.0" || typeof parsed["method"] !== "string")
      return rpcError(isJsonObject(parsed) ? (parsed["id"] ?? null) : null, -32600, "Invalid Request");
    const id = parsed["id"];
    if (id === undefined) return undefined; // a notification has no answer
    const params = isJsonObject(parsed["params"]) ? parsed["params"] : {};
    // the protocol fields of every request (binding-mcp 2.3): nothing is kept from one request for the next
    const meta = isJsonObject(params["_meta"]) ? params["_meta"] : {};
    const requested = meta[VERSION_KEY];
    if (typeof requested !== "string" || !isJsonObject(meta[CAPABILITIES_KEY]))
      return rpcError(id, -32602, `Invalid params: every request carries ${VERSION_KEY} and ${CAPABILITIES_KEY} in _meta`, { supported: [MCP_REVISION] });
    if (requested !== MCP_REVISION)
      return rpcError(id, UNSUPPORTED_PROTOCOL_VERSION, "Unsupported protocol version", { supported: [MCP_REVISION], requested });
    switch (parsed["method"]) {
      case "server/discover":
        return answer(id, {
          supportedVersions: [MCP_REVISION],
          capabilities,
          instructions,
          ttlMs: DISCOVER_TTL_MS,
          cacheScope: "public",
          _meta: { "io.modelcontextprotocol/serverInfo": { name: tool.name, version: tool.version } },
        });
      case "tools/list":
        return answer(id, { tools: tool.toolsList() as unknown as Json, ttlMs: TOOLS_LIST_TTL_MS, cacheScope: "public" });
      case "tools/call":
        return call(id, params, notify);
      default:
        return rpcError(id, -32601, "Method not found");
    }
  };
  return {
    handle,
    serveStdio: async (input, write) => {
      let pending = "";
      const decoder = new TextDecoder();
      for await (const chunk of input) {
        pending += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
        let newline = pending.indexOf("\n");
        while (newline >= 0) {
          const line = pending.slice(0, newline).trim();
          pending = pending.slice(newline + 1);
          if (line !== "") {
            const response = await handle(line, (notification) => write(`${compact(notification)}\n`));
            if (response !== undefined) write(`${compact(response)}\n`);
          }
          newline = pending.indexOf("\n");
        }
      }
    },
  };
};
