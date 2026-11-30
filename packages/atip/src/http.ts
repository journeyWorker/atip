/**
 * The HTTP binding (binding-http): a fetch handler `(Request) => Promise<Response>`. Every operation is `POST
 * {base}/<words>` with the input document as the JSON body; the envelope is the body of every answer, its status from
 * Table T3 (202 for accepted work), framing failures from T10, a stream as Server-Sent Events, and the derived
 * `openapi.json` with the RFC 9727 api-catalog that links it.
 */
import { conditionOf, type FailureDetails } from "./codes.ts";
import { httpStatus } from "./catalog.ts";
import { type Envelope, failureEnvelope, failureOf, schemaVersionOf, unresolved } from "./core.ts";
import { compact, isJsonObject, type JsonObject } from "./json.ts";
import type { Tool } from "./tool.ts";

/** Who sent a request: a caller id, or the details of `AUTHENTICATION_REQUIRED` (reason `MISSING`, `INVALID`, `EXPIRED`). */
export type Authentication = { readonly caller: string } | { readonly refused: FailureDetails };

export interface FetchHandlerOptions {
  /** The URL path prefix the tool is served under (`/api`; `""` at the root). */
  readonly base?: string;
  /** Checks a request's credential (core 14.3); without it every request is served. */
  readonly authenticate?: (request: Request) => Authentication | Promise<Authentication>;
  /** The `WWW-Authenticate` challenge of a 401 (`Bearer realm="acme"`). */
  readonly challenge?: string;
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(compact(body), { status, headers: { "content-type": "application/json", ...headers } });

/** The HTTP status of an envelope (Table T3). */
const statusOf = (envelope: Envelope, accepted: boolean): number => {
  if (envelope["ok"] === true) return accepted ? 202 : 200;
  const code = (envelope["error"] as JsonObject)["code"] as string;
  return httpStatus(code, conditionOf(code));
};

/** The fetch handler of a tool's HTTP binding. */
export const fetchHandler = (tool: Tool, options: FetchHandlerOptions = {}): ((request: Request) => Promise<Response>) => {
  const base = options.base ?? "";
  const catalog = tool.catalog("http");
  const core = tool.core;
  const framing = (status: number, message: string, reason: string, headers: Record<string, string> = {}) =>
    json(status, failureEnvelope(core, undefined, "1.0", failureOf("INPUT_INVALID", { message, reason, field: "" })), headers);
  return async (request) => {
    const url = new URL(request.url);
    const path = url.pathname;
    if (path === "/.well-known/api-catalog") {
      if (request.method !== "GET") return framing(405, "the api-catalog takes GET", "SYNTAX", { allow: "GET" });
      return new Response(
        compact({ linkset: [{ anchor: `${url.origin}${base}`, "service-desc": [{ href: `${url.origin}${base}/openapi.json`, type: "application/json" }] }] }),
        { status: 200, headers: { "content-type": "application/linkset+json" } },
      );
    }
    if (path !== base && !path.startsWith(`${base}/`)) {
      // no id of the catalog starts with `~`: a path outside the base names no operation and no group
      const words = path.split("/").filter((word) => word !== "");
      return json(404, unresolved(core, catalog, `~${words.join("_")}`, words.join("/")));
    }
    if (path === `${base}/openapi.json`) {
      if (request.method !== "GET") return framing(405, "openapi.json takes GET", "SYNTAX", { allow: "GET" });
      return json(200, tool.openApi());
    }
    if (request.method !== "POST") return framing(405, "an operation route takes POST", "SYNTAX", { allow: "POST" });
    const body = new Uint8Array(await request.arrayBuffer());
    const media = (request.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase();
    if (body.length > 0 && media !== "application/json") return framing(415, "the body is application/json", "SYNTAX");
    if (url.search !== "") return framing(400, "no argument travels in a URL", "SYNTAX");
    let caller: string | undefined;
    if (options.authenticate !== undefined) {
      const authentication = await options.authenticate(request);
      if ("refused" in authentication)
        return json(
          401,
          failureEnvelope(core, undefined, "1.0", failureOf("AUTHENTICATION_REQUIRED", authentication.refused)),
          options.challenge === undefined ? {} : { "www-authenticate": options.challenge },
        );
      caller = authentication.caller;
    }
    const words = path.slice(base.length).split("/").filter((word) => word !== "");
    const id = words.join("_");
    const operation = catalog.operations.get(id);
    if (operation === undefined) {
      const envelope = unresolved(core, catalog, id, words.join("/"));
      return json(statusOf(envelope, false), envelope);
    }
    let document: unknown = {};
    if (body.length > 0) {
      const max = (operation.document["input"] as JsonObject)["maxBytes"] as number;
      if (body.length > max) {
        const envelope = failureEnvelope(
          core,
          id,
          schemaVersionOf(operation),
          failureOf("INPUT_TOO_LARGE", { message: `the body is ${body.length} bytes, over input.maxBytes ${max}`, reason: "TOO_MANY_BYTES", field: "" }),
        );
        return json(413, envelope);
      }
      try {
        document = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
      } catch {
        // the body is the request frame (core 4.4 step 1): its failure names no operation, as one before resolution
        return framing(400, "the body is not JSON", "NOT_JSON");
      }
      if (!isJsonObject(document)) return framing(400, "the body is not an object", "NOT_OBJECT");
    }
    const answer = await tool.handle("http", { operation: id, arguments: document }, { bytes: body.length, ...(caller === undefined ? {} : { caller }) });
    if (answer.kind === "envelope") {
      const accepted = operation.document["async"] !== undefined;
      const status = statusOf(answer.envelope, accepted);
      return json(status, answer.envelope, status === 503 && answer.retryAfter !== undefined ? { "retry-after": String(answer.retryAfter) } : {});
    }
    const encoder = new TextEncoder();
    const lines = answer.lines;
    return new Response(
      new ReadableStream<Uint8Array>({
        async start(controller) {
          for await (const line of lines) controller.enqueue(encoder.encode(`event: ${String(line["type"])}\ndata: ${compact(line)}\n\n`));
          controller.close();
        },
      }),
      { status: 200, headers: { "content-type": "text/event-stream" } },
    );
  };
};
