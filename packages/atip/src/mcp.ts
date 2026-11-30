/**
 * The MCP binding (binding-mcp): one MCP tool per operation, `tools/list` derived from the catalog, `tools/call`
 * answering the envelope in `structuredContent` and as compact JSON text, `isError` from `ok`, `-32602` with the failure
 * envelope as `data` for a group or an unknown tool, and one `notifications/progress` per stream event when the caller
 * gives a `progressToken`. The JSON-RPC 2.0 framing is the few methods this needs (`initialize`, `ping`,
 * `tools/list`, `tools/call`); `serveStdio` runs it over newline-delimited stdin and stdout.
 */
import { unresolved } from "./core.ts";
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
  const instructions = `${tool.name}: call the tool \`schema\` to learn every operation, argument and error${
    level === "L2" ? "; the guide is the tool `skills_show`" : ""
  }. Every answer is one envelope in structuredContent.`;
  const call = async (id: Json, params: JsonObject, notify: (notification: JsonRpcMessage) => void): Promise<JsonRpcMessage> => {
    const name = typeof params["name"] === "string" ? params["name"] : "";
    if (!catalog.operations.has(name)) {
      const envelope = unresolved(tool.core, catalog, name);
      return rpcError(id, -32602, catalog.groups.has(name) || name === "" ? `${name} is a group, not a tool` : `Unknown tool: ${name}`, envelope);
    }
    const meta = isJsonObject(params["_meta"]) ? params["_meta"] : {};
    const token = meta["progressToken"];
    const answer = await tool.handle(
      "mcp",
      { operation: name, arguments: params["arguments"] ?? {} },
      { stdio, ...(options.caller === undefined ? {} : { caller: options.caller }) },
    );
    let envelope: JsonObject;
    if (answer.kind === "envelope") envelope = answer.envelope;
    else {
      let count = 0;
      let last: JsonObject = {};
      for await (const line of answer.lines) {
        last = line;
        if (line["type"] === "event" && (typeof token === "string" || typeof token === "number"))
          notify({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: token, progress: ++count, message: compact(line["data"]) } });
      }
      envelope = last["result"] as JsonObject;
    }
    return {
      jsonrpc: "2.0",
      id,
      result: { content: [{ type: "text", text: compact(envelope) }], structuredContent: envelope, isError: envelope["ok"] !== true },
    };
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
        return { jsonrpc: "2.0", id, result: { tools: tool.toolsList(stdio) as unknown as Json } };
      case "tools/call":
        // arguments that are no object reach the core, which refuses them in the envelope (binding-mcp 4.2)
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
