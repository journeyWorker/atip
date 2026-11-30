/**
 * The MCP binding (binding-mcp): three MCP tools named by effect, `read`, `write` and `destructive`, each taking
 * `{operation, arguments}` and serving only the operations of its effect; `tools/list` is those three, the same for
 * every ATIP tool, and discovery is `read` with `{"operation": "schema"}`. A call answers the envelope in
 * `structuredContent` and as compact JSON text, `isError` from `ok`; an operation called through another effect's tool
 * is refused with `INPUT_INVALID`, reason `WRONG_TOOL`. When the caller gives a `progressToken`, each stream event is
 * one `notifications/progress`. The JSON-RPC 2.0 framing is the few methods this needs, in both MCP eras: a request whose
 * `_meta` carries `io.modelcontextprotocol/protocolVersion` `2026-07-28` is served without a handshake (`server/discover`,
 * `tools/list`, `tools/call`, each result with `resultType`), and `initialize` agrees on `2025-11-25` for a client of that
 * era (`ping`, `tools/list`, `tools/call`); `serveStdio` runs it over newline-delimited stdin and stdout.
 */
import { MCP_TOOLS, type McpTool } from "./catalog.ts";
import type { FailureDetails } from "./codes.ts";
import { failureEnvelope, failureOf, unresolved } from "./core.ts";
import { compact, isJsonObject, type Json, type JsonObject } from "./json.ts";
import type { Tool } from "./tool.ts";

/** The stateless revision: the version travels in every request's `_meta`, and there is no handshake. */
const MODERN = "2026-07-28";
/** The revision of the `initialize` handshake, the only one `initialize` agrees on. */
const LEGACY = "2025-11-25";
/** The `_meta` key of a request's protocol version in the stateless revision. */
const VERSION_KEY = "io.modelcontextprotocol/protocolVersion";
/** The JSON-RPC error of a version the server does not speak (MCP 2026-07-28: UnsupportedProtocolVersionError). */
const UNSUPPORTED_PROTOCOL_VERSION = -32022;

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
    level === "L2" ? `; the guide is \`read\` with {"operation":"skills_show"}` : ""
  }. Every answer is one envelope in structuredContent.`;
  const discover = { operation: "schema", arguments: {} };
  const refusal = (operation: string | undefined, schemaVersion: string, code: string, details: FailureDetails) =>
    failureEnvelope(tool.core, operation, schemaVersion, failureOf(code, details));
  const result = (id: Json, envelope: JsonObject): JsonRpcMessage => ({
    jsonrpc: "2.0",
    id,
    result: { content: [{ type: "text", text: compact(envelope) }], structuredContent: envelope, isError: envelope["ok"] !== true },
  });
  /** A response in the stateless revision: every result carries `resultType` (binding-mcp 3.1: no atip meaning). */
  const modern = (response: JsonRpcMessage): JsonRpcMessage =>
    isJsonObject(response["result"]) ? { ...response, result: { ...response["result"], resultType: "complete" } } : response;
  /** A `tools/call`, resolved in the order of binding-mcp 2.1.2: the tool, the operation, its group, its effect. */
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
    const input = params["arguments"] ?? {};
    if (!isJsonObject(input))
      return result(id, refusal(undefined, "1.0", "INPUT_INVALID", { message: "the tool arguments are an object", reason: "INVALID_VALUE", field: "" }));
    const operationId = input["operation"];
    if (typeof operationId !== "string")
      return result(
        id,
        refusal(
          undefined,
          "1.0",
          "INPUT_INVALID",
          operationId === undefined
            ? { message: "the tool arguments need an operation", reason: "MISSING_ARGUMENT", field: "/operation", hint: { text: "name the operation, for example schema", ...discover } }
            : { message: "operation must be a string", reason: "INVALID_VALUE", field: "/operation", received: operationId },
        ),
      );
    const extra = Object.keys(input).find((key) => key !== "operation" && key !== "arguments");
    if (extra !== undefined)
      return result(
        id,
        refusal(undefined, "1.0", "INPUT_INVALID", {
          message: `the tool arguments have no member ${extra}`,
          reason: "UNKNOWN_ARGUMENT",
          field: `/${extra.replaceAll("~", "~0").replaceAll("/", "~1")}`,
          expected: ["operation", "arguments"],
        }),
      );
    const operation = catalog.operations.get(operationId);
    if (operation === undefined) return result(id, unresolved(tool.core, catalog, operationId));
    const effect = operation.document["effect"] as McpTool;
    if (effect !== name) {
      // the refusal names the version of the operation's output, as an answer of the operation would (core 5.8)
      const output = (operation.document["outputs"] as ReadonlyArray<JsonObject>)[0];
      return result(
        id,
        refusal(operationId, typeof output?.["schemaVersion"] === "string" ? output["schemaVersion"] : "1.0", "INPUT_INVALID", {
          message: `${operationId} is a ${effect} operation: call it through the ${effect} tool`,
          reason: "WRONG_TOOL",
          field: "/operation",
          hint: {
            text: `call ${operationId} through the ${effect} tool`,
            operation: operationId,
            arguments: isJsonObject(input["arguments"]) ? input["arguments"] : {},
          },
        }),
      );
    }
    // only an omitted `arguments` is the empty input document (binding-mcp 2.2.1); any other value that is not an object is
    // refused, its pointer into the tool's arguments (T10)
    const given = input["arguments"];
    if (given !== undefined && !isJsonObject(given)) {
      const output = (operation.document["outputs"] as ReadonlyArray<JsonObject>)[0];
      return result(
        id,
        refusal(operationId, typeof output?.["schemaVersion"] === "string" ? output["schemaVersion"] : "1.0", "INPUT_INVALID", {
          message: "the tool's arguments member is the input document, a JSON object",
          reason: "NOT_OBJECT",
          field: "/arguments",
          ...(given === null ? {} : { received: given }),
        }),
      );
    }
    const meta = isJsonObject(params["_meta"]) ? params["_meta"] : {};
    const token = meta["progressToken"];
    const answer = await tool.handle(
      "mcp",
      { operation: operationId, arguments: given ?? {} },
      { stdio, ...(options.caller === undefined ? {} : { caller: options.caller }) },
    );
    if (answer.kind === "envelope") return result(id, answer.envelope);
    let count = 0;
    let last: JsonObject = {};
    for await (const line of answer.lines) {
      last = line;
      if (line["type"] === "event" && (typeof token === "string" || typeof token === "number"))
        notify({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: token, progress: ++count, message: compact(line["data"]) } });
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
    if (id === undefined) return undefined; // a notification (notifications/initialized, cancellations) has no answer
    const params = isJsonObject(parsed["params"]) ? parsed["params"] : {};
    const requested = isJsonObject(params["_meta"]) ? params["_meta"][VERSION_KEY] : undefined;
    if (requested !== undefined && requested !== MODERN)
      return rpcError(id, UNSUPPORTED_PROTOCOL_VERSION, "Unsupported protocol version", { supported: [MODERN, LEGACY], requested });
    if (requested === MODERN) {
      // the stateless revision: no handshake, the version in every request (MCP 2026-07-28)
      switch (parsed["method"]) {
        case "server/discover":
          return modern({
            jsonrpc: "2.0",
            id,
            result: {
              supportedVersions: [MODERN, LEGACY],
              capabilities: { tools: {} },
              _meta: { "io.modelcontextprotocol/serverInfo": { name: tool.name, version: tool.version } },
              instructions,
              ttlMs: 0,
              cacheScope: "private",
            },
          });
        case "tools/list":
          return modern({ jsonrpc: "2.0", id, result: { tools: tool.toolsList() as unknown as Json, ttlMs: 0, cacheScope: "private" } });
        case "tools/call":
          return modern(await call(id, params, notify));
        default:
          return rpcError(id, -32601, `Method not found: ${parsed["method"]}`);
      }
    }
    switch (parsed["method"]) {
      case "initialize":
        // the handshake of 2025-11-25, whatever the client asks: the stateless revision has none
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: LEGACY,
            capabilities: { tools: {} },
            serverInfo: { name: tool.name, version: tool.version },
            instructions,
          },
        };
      case "ping":
        return { jsonrpc: "2.0", id, result: {} };
      case "tools/list":
        return { jsonrpc: "2.0", id, result: { tools: tool.toolsList() as unknown as Json } };
      case "tools/call":
        return call(id, params, notify);
      default:
        return rpcError(id, -32601, `Method not found: ${parsed["method"]}`);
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
