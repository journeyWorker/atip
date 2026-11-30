/**
 * The MCP binding (binding-mcp): three MCP tools named by effect, `read`, `write` and `destructive`, each taking
 * `{operation, arguments}` and serving only the operations of its effect; `tools/list` is those three, the same for
 * every ATIP tool, and discovery is `read` with `{"operation": "schema"}`. A call answers the envelope in
 * `structuredContent` and as compact JSON text, `isError` from `ok`; an operation called through another effect's tool
 * is refused with `INPUT_INVALID`, reason `WRONG_TOOL`. When the caller gives a `progressToken`, each stream event is
 * one `notifications/progress`. The JSON-RPC 2.0 framing is the few methods this needs (`initialize`, `ping`,
 * `tools/list`, `tools/call`); `serveStdio` runs it over newline-delimited stdin and stdout.
 */
import { MCP_TOOLS, type McpTool } from "./catalog.ts";
import { failureEnvelope, failureOf, schemaVersionOf, unresolved } from "./core.ts";
import { compact, isJsonObject, type Json, type JsonObject } from "./json.ts";
import type { Tool } from "./tool.ts";

/** The MCP revisions this server speaks (binding-mcp 1.2); the newest answers a client that asks for another. */
const PROTOCOL_VERSIONS = ["2026-07-28", "2025-11-25"];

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
  const instructions = `${tool.name}: call the tool \`read\` with {"operation": "schema"} to learn every operation, argument and error${
    level === "L2" ? `, and with {"operation": "skills_show"} for the guide` : ""
  }; run each operation through the tool of its effect (read, write, destructive). Every answer is one envelope in structuredContent.`;
  const result = (id: Json, envelope: JsonObject): JsonRpcMessage => ({
    jsonrpc: "2.0",
    id,
    result: { content: [{ type: "text", text: compact(envelope) }], structuredContent: envelope, isError: envelope["ok"] !== true },
  });
  const call = async (id: Json, params: JsonObject, notify: (notification: JsonRpcMessage) => void): Promise<JsonRpcMessage> => {
    const name = params["name"];
    if (typeof name !== "string" || !(MCP_TOOLS as ReadonlyArray<string>).includes(name))
      return rpcError(id, -32602, `Unknown tool: ${String(name)}; the tools are ${MCP_TOOLS.join(", ")}`);
    const input = params["arguments"] ?? {};
    if (!isJsonObject(input) || typeof input["operation"] !== "string")
      return result(
        id,
        failureEnvelope(
          tool.core,
          undefined,
          "1.0",
          failureOf("OPERATION_REQUIRED", {
            message: `the tool ${name} takes {operation, arguments}`,
            expected: [...catalog.operations.entries()].filter(([, operation]) => operation.document["effect"] === name).map(([op]) => op),
          }),
        ),
      );
    const extra = Object.keys(input).find((key) => key !== "operation" && key !== "arguments");
    if (extra !== undefined)
      return result(
        id,
        failureEnvelope(tool.core, undefined, "1.0", failureOf("INPUT_INVALID", { message: `the tool ${name} takes no ${extra}`, reason: "SYNTAX", field: "" })),
      );
    const operationId = input["operation"];
    const operation = catalog.operations.get(operationId);
    if (operation === undefined) return result(id, unresolved(tool.core, catalog, operationId));
    const effect = operation.document["effect"] as McpTool;
    if (effect !== name)
      return result(
        id,
        failureEnvelope(
          tool.core,
          operationId,
          schemaVersionOf(operation),
          failureOf("INPUT_INVALID", {
            message: `${operationId} is a ${effect} operation, not one of the tool ${name}`,
            reason: "WRONG_TOOL",
            field: "/operation",
            hint: { text: `call ${operationId} through the tool ${effect}` },
          }),
        ),
      );
    const meta = isJsonObject(params["_meta"]) ? params["_meta"] : {};
    const token = meta["progressToken"];
    const answer = await tool.handle(
      "mcp",
      { operation: operationId, arguments: input["arguments"] ?? {} },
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
    switch (parsed["method"]) {
      case "initialize": {
        const asked = params["protocolVersion"];
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: typeof asked === "string" && PROTOCOL_VERSIONS.includes(asked) ? asked : (PROTOCOL_VERSIONS[0] as string),
            capabilities: { tools: {} },
            serverInfo: { name: tool.name, version: tool.version },
            instructions,
          },
        };
      }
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
