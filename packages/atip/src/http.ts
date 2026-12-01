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

/**
 * Who sent a request (Table T10 step 4): a caller id; the details of `AUTHENTICATION_REQUIRED` for a credential presented
 * and not valid (reason `INVALID` or `EXPIRED`); or, for a request that presents none, the details (reason `MISSING`)
 * it is answered with where a caller is required.
 */
export type Authentication =
  | { readonly caller: string }
  | { readonly refused: FailureDetails }
  | { readonly missing: FailureDetails };

export interface FetchHandlerOptions {
  /** The URL path prefix the tool is served under (`/api`; `""` at the root). */
  readonly base?: string;
  /** Reads a request's credential (core 14.3); without it the deployment takes no credential and serves every request. */
  readonly authenticate?: (request: Request) => Authentication | Promise<Authentication>;
  /**
   * The operations that answer a request without a caller (typically `schema` and `skills_show`), with `authenticate`:
   * the deployment's choice, not the catalog's. Every other operation requires a caller, and the discovery routes take
   * one where `schema` does (binding-http 5.2.2).
   */
  readonly open?: ReadonlyArray<string>;
  /**
   * The `WWW-Authenticate` challenge of a 401 for a request that presents no credential (reason `MISSING`); with
   * `authenticate`, `Bearer realm="<tool name>"` when omitted. A Bearer challenge follows RFC 6750 section 3: for a
   * credential that is invalid or expired (reason `INVALID` or `EXPIRED`) the handler adds `error="invalid_token"`; give
   * at least a `realm`. Another scheme is sent as it stands.
   */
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
  const challenge = options.challenge ?? `Bearer realm="${catalog.tool.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
  const bearer = /^Bearer\s/iu.test(challenge);
  /** A 401 (T10 steps 4 to 6): the same answer wherever it is given, naming no operation. */
  const unauthenticated = (details: FailureDetails, invalid = false) =>
    json(401, failureEnvelope(core, undefined, "1.0", failureOf("AUTHENTICATION_REQUIRED", details)), {
      "www-authenticate": invalid && bearer ? `${challenge}, error="invalid_token"` : challenge,
    });
  /** The credential of `request` (T10 step 4): its refusal, or who sent it and whether it presented none. */
  const authenticate = async (request: Request) => {
    const authentication = options.authenticate === undefined ? undefined : await options.authenticate(request);
    if (authentication !== undefined && "refused" in authentication) return { refused: unauthenticated(authentication.refused, true) };
    const missing = authentication !== undefined && "missing" in authentication ? authentication.missing : undefined;
    const caller = authentication !== undefined && "caller" in authentication ? authentication.caller : undefined;
    return { missing, caller };
  };
  /** An operation answers a request without a caller when the deployment takes no credential or lists it open. */
  const isOpen = (missing: FailureDetails | undefined, operation: string) => missing === undefined || (options.open ?? []).includes(operation);
  /**
   * A discovery answer (binding-http 5.2.2): the method, then the credential (T10 step 4) and, where `schema` takes a caller,
   * the caller (step 6); HEAD gets the status and headers of the GET, no body (RFC 9110).
   */
  const discovery = async (request: Request, label: string, answer: () => Response): Promise<Response> => {
    if (request.method !== "GET" && request.method !== "HEAD") return framing(405, `${label} takes GET and HEAD`, "SYNTAX", { allow: "GET, HEAD" });
    const credential = await authenticate(request);
    const response =
      "refused" in credential
        ? credential.refused
        : credential.missing !== undefined && !isOpen(credential.missing, "schema")
          ? unauthenticated(credential.missing)
          : answer();
    return request.method === "HEAD" ? new Response(null, { status: response.status, headers: response.headers }) : response;
  };
  return async (request) => {
    const url = new URL(request.url);
    const path = url.pathname;
    // a discovery route answers whatever the query string, the media type or the body
    if (path === "/.well-known/api-catalog")
      return discovery(
        request,
        "the api-catalog",
        () =>
          new Response(
            compact({ linkset: [{ anchor: `${url.origin}${base}`, "service-desc": [{ href: `${url.origin}${base}/openapi.json`, type: "application/json" }] }] }),
            { status: 200, headers: { "content-type": "application/linkset+json" } },
          ),
      );
    if (path === `${base}/openapi.json`) return discovery(request, "openapi.json", () => json(200, tool.openApi()));
    if (request.method !== "POST") return framing(405, "an operation route takes POST", "SYNTAX", { allow: "POST" });
    // T10 in its order: the media type, the query string, the credential, the route, the caller, the size; the body last
    const media = (request.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase();
    // a body is a Content-Length over 0 or any Transfer-Encoding, judged before a byte is read
    const hasBody = Number(request.headers.get("content-length") ?? "0") > 0 || request.headers.has("transfer-encoding");
    if (media !== "application/json" && hasBody) return framing(415, "the body is application/json", "SYNTAX");
    if (url.search !== "") return framing(400, "no argument travels in a URL", "SYNTAX");
    const credential = await authenticate(request);
    if ("refused" in credential) return credential.refused;
    const { missing, caller } = credential;
    const open = (operation: string) => isOpen(missing, operation);
    // a path outside the base names nothing, and tells a request without a caller no more than an unknown route does:
    // no id of the catalog starts with `~`
    const outside = path !== base && !path.startsWith(`${base}/`);
    const words = (outside ? path : path.slice(base.length)).split("/").filter((word) => word !== "");
    const id = `${outside ? "~" : ""}${words.join("_")}`;
    const operation = catalog.operations.get(id);
    if (operation === undefined) {
      // a request without a caller learns no route where any operation requires one
      if (missing !== undefined && [...catalog.operations.keys()].some((other) => !open(other))) return unauthenticated(missing);
      const envelope = unresolved(core, catalog, id, words.join("/"));
      return json(statusOf(envelope, false), envelope);
    }
    if (missing !== undefined && !open(id)) return unauthenticated(missing);
    const max = (operation.document["input"] as JsonObject)["maxBytes"] as number;
    // the answer closes the connection: the rest of the body is not read
    const tooLarge = (message: string) =>
      json(
        413,
        failureEnvelope(core, id, schemaVersionOf(operation), failureOf("INPUT_TOO_LARGE", { message, reason: "TOO_MANY_BYTES", field: "" })),
        { connection: "close" },
      );
    const declared = Number(request.headers.get("content-length") ?? "0");
    if (declared > max) return tooLarge(`the body is ${declared} bytes, over input.maxBytes ${max}`);
    const body = media === "application/json" ? await readBody(request, max) : new Uint8Array();
    if (body === undefined) return tooLarge(`the body is over input.maxBytes ${max}`);
    const notDocument = (message: string, reason: string) =>
      json(400, failureEnvelope(core, id, schemaVersionOf(operation), failureOf("INPUT_INVALID", { message, reason, field: "" })));
    let document: unknown = {};
    if (body.length > 0) {
      try {
        document = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
      } catch {
        return notDocument("the body is not JSON", "NOT_JSON");
      }
      if (!isJsonObject(document)) return notDocument("the body is not an object", "NOT_OBJECT");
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

/**
 * A request body read up to `max` bytes (core 14.5: `input.maxBytes` before parsing); `undefined` as soon as it holds
 * more, without reading the rest.
 */
const readBody = async (request: Request, max: number): Promise<Uint8Array | undefined> => {
  if (request.body === null) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Array<Uint8Array> = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > max) {
      await reader.cancel();
      return undefined;
    }
    chunks.push(value);
  }
  const body = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.length;
  }
  return body;
};
