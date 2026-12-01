/**
 * Idempotency keys under concurrency and across tools, the empty `planDigest` and `cursor`, and an HTTP body that is
 * bounded before it is read.
 */
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { z } from "zod";
import {
  defineError,
  defineOperation,
  defineTool,
  fetchHandler,
  type IdempotencyStore,
  type JsonObject,
  memoryIdempotencyStore,
  report,
} from "../src/index.ts";
import { reserved } from "../src/zod.ts";
import { isJsonObject } from "../src/json.ts";
import { acme } from "./acme.ts";

const error = (answer: { kind: string; envelope?: JsonObject }) => (answer.kind === "envelope" ? answer.envelope?.["error"] : undefined);

describe("idempotency keys", () => {
  const Busy = defineError({ code: "QUEUE_UNAVAILABLE", meaning: "The queue is busy", fix: "Repeat later" });
  /** A tool whose `job_start` waits for `gate`, then answers what `next` holds for that call. */
  const tool = (name: string, store: IdempotencyStore, next: () => "refuse" | "throw" | "run", gate: Promise<void> = Promise.resolve()) =>
    defineTool({
      name,
      version: "1.0.0",
      level: "L1",
      groups: { job: "Jobs" },
      idempotency: store,
      operations: [
        defineOperation(
          {
            operation: "job_start",
            summary: "Start a job",
            effect: "write",
            idempotency: "replay-safe",
            input: z.object({ idempotencyKey: reserved.idempotencyKey }),
            outputs: [report("Started", z.object({ tool: z.string() }))],
            errors: [Busy],
            examples: [{}],
          },
          () => {
            const outcome = next();
            if (outcome === "throw") throw new Error("the handler broke");
            return Effect.promise(() => gate).pipe(
              Effect.flatMap(() => (outcome === "refuse" ? Busy.fail({ message: "the queue is busy" }) : Effect.succeed({ tool: name }))),
            );
          },
        ),
      ],
    });
  const start = { operation: "job_start", arguments: { idempotencyKey: "k1" } };

  test("a refused first request hands its refusal to a waiter, and frees the key", async () => {
    const gate = Promise.withResolvers<void>();
    const outcomes: Array<"refuse" | "run"> = ["refuse", "run"];
    const jobs = tool("jobs", memoryIdempotencyStore(), () => outcomes.shift() ?? "run", gate.promise);
    const first = jobs.handle("http", start);
    const waiter = jobs.handle("http", start);
    gate.resolve();
    expect(error(await first)).toMatchObject({ code: "QUEUE_UNAVAILABLE", refused: true });
    expect(error(await waiter)).toMatchObject({ code: "QUEUE_UNAVAILABLE", refused: true });
    const again = await jobs.handle("http", start);
    expect(again.kind === "envelope" && again.envelope["data"]).toEqual({ tool: "jobs" });
  });

  test("a throw releases the key: a waiter gets INTERNAL and the next request runs", async () => {
    const outcomes: Array<"throw" | "run"> = ["throw", "run"];
    const jobs = tool("jobs", memoryIdempotencyStore(), () => outcomes.shift() ?? "run");
    const [first, waiter] = await Promise.all([jobs.handle("http", start), jobs.handle("http", start)]);
    expect(error(first)).toMatchObject({ code: "INTERNAL" });
    expect(error(waiter)).toMatchObject({ code: "INTERNAL" });
    const again = await jobs.handle("http", start);
    expect(again.kind === "envelope" && again.envelope["data"]).toEqual({ tool: "jobs" });
  });

  test("a key is scoped to the tool: two tools on one store do not replay each other", async () => {
    const store = memoryIdempotencyStore();
    const alpha = await tool("alpha", store, () => "run").handle("http", start);
    const beta = await tool("beta", store, () => "run").handle("http", start);
    expect(alpha.kind === "envelope" && alpha.envelope["data"]).toEqual({ tool: "alpha" });
    expect(beta.kind === "envelope" && beta.envelope["data"]).toEqual({ tool: "beta" });
  });
});

describe("empty control strings (core 4.3.1)", () => {
  test("an empty planDigest is PLAN_STALE", async () => {
    const answer = await acme().handle("http", {
      operation: "member_purge",
      arguments: { team: "core", before: "2020-01-01", commit: true, planDigest: "" },
    });
    expect(error(answer)).toMatchObject({ code: "PLAN_STALE", field: "/planDigest" });
  });

  test("an empty cursor is CURSOR_INVALID", async () => {
    const answer = await acme().handle("http", { operation: "member_list", arguments: { team: "core", cursor: "" } });
    expect(error(answer)).toMatchObject({
      code: "CURSOR_INVALID",
      field: "/cursor",
      hint: { operation: "member_list", arguments: { team: "core" } },
    });
  });

  test("an idempotencyKey of 1 to 255 printable ASCII characters is the whole domain (core 4.3.1)", async () => {
    for (const idempotencyKey of ["", "two words", "tab\t", "é", "k".repeat(256)]) {
      const answer = await acme().handle("http", { operation: "deploy_start", arguments: { environment: "staging", idempotencyKey } });
      expect(error(answer)).toMatchObject({ code: "INPUT_INVALID", reason: "INVALID_VALUE", field: "/idempotencyKey" });
    }
    const schemas = acme().catalog("http").operations.get("deploy_start")?.schemas;
    expect(JSON.stringify(schemas)).toContain('"idempotencyKey":{"type":"string","pattern":"^[!-~]{1,255}$"}');
  });
});

const metaOfBody = (body: unknown) => {
  const meta = isJsonObject(body) ? body["meta"] : undefined;
  return isJsonObject(meta) ? meta : {};
};

describe("the 401 of an HTTP deployment", () => {
  const authenticate = (request: Request) => {
    const presented = request.headers.get("authorization");
    if (presented === null) return { missing: { message: "the request has no credential", reason: "MISSING" } };
    return presented === "Bearer t" ? { caller: "c" } : { refused: { message: "not issued", reason: "INVALID" } };
  };
  const post = (fetch: (request: Request) => Promise<Response>, path: string, headers: Record<string, string> = {}) =>
    fetch(new Request(`https://acme.example/api/${path}`, { method: "POST", headers }));

  test("an unknown route and a closed operation without a caller are answered alike", async () => {
    const closed = fetchHandler(acme(), { base: "/api", authenticate });
    const unknown = await post(closed, "nowhere");
    const known = await post(closed, "member/show");
    expect(known.status).toBe(401);
    expect(known.status).toBe(unknown.status);
    expect(Object.fromEntries(known.headers)).toEqual(Object.fromEntries(unknown.headers));
    const body = await known.json();
    expect(body).toEqual(await unknown.json());
    expect(metaOfBody(body)["operation"]).toBeUndefined();
  });

  test("the default challenge is Bearer with the tool's realm, and an invalid credential adds error=invalid_token (RFC 6750)", async () => {
    const handler = fetchHandler(acme(), { base: "/api", authenticate });
    const realm = `Bearer realm="${acme().catalog("http").tool}"`;
    expect((await post(handler, "member/show")).headers.get("www-authenticate")).toBe(realm);
    expect((await post(handler, "member/show", { authorization: "Bearer x" })).headers.get("www-authenticate")).toBe(`${realm}, error="invalid_token"`);
  });

  test("an explicit challenge of another scheme is sent as it stands", async () => {
    const handler = fetchHandler(acme(), { base: "/api", authenticate, challenge: 'Basic realm="acme"' });
    expect((await post(handler, "member/show", { authorization: "Bearer x" })).headers.get("www-authenticate")).toBe('Basic realm="acme"');
  });
});

describe("OPERATION_REQUIRED names the group it resolved to", () => {
  const metaOf = (answer: { kind: string; envelope?: JsonObject }) => {
    const meta = answer.kind === "envelope" ? answer.envelope?.["meta"] : undefined;
    return isJsonObject(meta) ? meta : {};
  };

  test("meta.operation is the group id; the bare root has none", async () => {
    const tool = acme();
    const group = await tool.handle("http", { operation: "member", arguments: {} });
    const root = await tool.handle("http", { operation: "", arguments: {} });
    expect(error(group)).toMatchObject({ code: "OPERATION_REQUIRED" });
    expect(metaOf(group)["operation"]).toBe("member");
    expect(error(root)).toMatchObject({ code: "OPERATION_REQUIRED" });
    expect(metaOf(root)["operation"]).toBeUndefined();
    const over = await fetchHandler(tool, { base: "/api" })(new Request("https://acme.example/api/member", { method: "POST" }));
    expect(metaOfBody(await over.json())["operation"]).toBe("member");
  });
});

describe("an HTTP body is bounded before it is read", () => {
  /** A body of `size` bytes in chunks of 1024, counting the bytes the handler pulled. */
  const counted = (size: number) => {
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulled >= size) return controller.close();
        const chunk = new TextEncoder().encode(" ".repeat(Math.min(1024, size - pulled)));
        pulled += chunk.length;
        controller.enqueue(chunk);
      },
    });
    return { body, pulled: () => pulled };
  };
  const post = (fetch: (request: Request) => Promise<Response>, body: ReadableStream<Uint8Array>, headers: Record<string, string> = {}, query = "") =>
    fetch(
      new Request(`https://acme.example/api/member/show${query}`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer t", ...headers },
        body,
        duplex: "half",
      } as RequestInit),
    );
  const handler = () =>
    fetchHandler(acme(), {
      base: "/api",
      authenticate: (request) =>
        request.headers.get("authorization") === null ? { missing: { message: "no credential", reason: "MISSING" } } : { caller: "c" },
    });

  test("a Content-Length over input.maxBytes is 413 before any byte is read", async () => {
    const source = counted(100_000);
    const answer = await post(handler(), source.body, { "content-length": "100000" });
    expect(answer.status).toBe(413);
    expect(source.pulled()).toBeLessThanOrEqual(1024); // a stream may prefetch one chunk on its own
  });

  test("a streamed body is read only to the chunk past input.maxBytes", async () => {
    const source = counted(1_000_000);
    const answer = await post(handler(), source.body);
    expect(answer.status).toBe(413);
    expect(((await answer.json()) as { error: unknown }).error).toMatchObject({ code: "INPUT_TOO_LARGE", field: "" });
    // 4096 + 1 bytes end in the fifth chunk of 1024; the stream may prefetch one more on its own
    expect(source.pulled()).toBeLessThanOrEqual(6 * 1024);
  });

  test("the query string and the credential are checked before the body", async () => {
    expect((await post(handler(), counted(1_000_000).body, {}, "?x=1")).status).toBe(400);
    const anonymous = await handler()(
      new Request("https://acme.example/api/member/show", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: counted(1_000_000).body,
        duplex: "half",
      } as RequestInit),
    );
    expect(anonymous.status).toBe(401);
  });
});

describe("framing a request body", () => {
  const open = fetchHandler(acme(), { base: "/api" });
  const empty = () => new ReadableStream<Uint8Array>({ start: (controller) => controller.close() });
  const post = (path: string, headers: Record<string, string>, body: ReadableStream<Uint8Array> | string | null = null) =>
    open(new Request(`https://acme.example/api/${path}`, { method: "POST", headers, body, duplex: "half" } as RequestInit));

  test("an empty chunked body without the JSON media type is 415; with it, the empty document", async () => {
    const chunked = { "transfer-encoding": "chunked" };
    expect((await post("member/show", { ...chunked, "content-type": "text/plain" }, empty())).status).toBe(415);
    const answer = await post("schema", { ...chunked, "content-type": "application/json" }, empty());
    expect(answer.status).toBe(200);
  });

  test("a chunked body over input.maxBytes is 413 and closes the connection, so does a declared one", async () => {
    const long = new ReadableStream<Uint8Array>({
      pull: (controller) => controller.enqueue(new TextEncoder().encode(" ".repeat(1024))),
    });
    const chunked = await post("schema", { "content-type": "application/json", "transfer-encoding": "chunked" }, long);
    expect(chunked.status).toBe(413);
    expect(chunked.headers.get("connection")).toBe("close");
    const declared = await post("schema", { "content-type": "application/json", "content-length": "1000000" }, empty());
    expect(declared.status).toBe(413);
    expect(declared.headers.get("connection")).toBe("close");
  });

  test("a body that is not JSON or not an object still names the operation", async () => {
    for (const [body, reason] of [["{", "NOT_JSON"], ["[]", "NOT_OBJECT"]] as const) {
      const answer = await post("schema", { "content-type": "application/json", "content-length": String(body.length) }, body);
      const envelope = (await answer.json()) as { error: { reason: string }; meta: Record<string, unknown> };
      expect(envelope.error.reason).toBe(reason);
      expect(envelope.meta).toMatchObject({ operation: "schema", schemaVersion: "2.0" });
    }
  });
});

describe("the discovery routes", () => {
  const open = fetchHandler(acme(), { base: "/api" });

  test("HEAD answers the headers of GET without a body, whatever the query string or the body", async () => {
    for (const url of ["https://acme.example/api/openapi.json?x=1", "https://acme.example/.well-known/api-catalog"]) {
      const answer = await open(new Request(url, { method: "HEAD" }));
      expect(answer.status).toBe(200);
      expect(await answer.text()).toBe("");
      const refused = await open(new Request(url, { method: "POST" }));
      expect(refused.status).toBe(405);
      expect(refused.headers.get("allow")).toBe("GET, HEAD");
    }
  });

  test("an invalid credential is refused there, and a request without one answers where schema does", async () => {
    const authenticate = (request: Request) => {
      const presented = request.headers.get("authorization");
      if (presented === null) return { missing: { message: "no credential", reason: "MISSING" } };
      return presented === "Bearer t" ? { caller: "c" } : { refused: { message: "not issued", reason: "INVALID" } };
    };
    const get = (fetch: (request: Request) => Promise<Response>, headers: Record<string, string> = {}) =>
      fetch(new Request("https://acme.example/api/openapi.json", { headers }));
    const schemaOpen = fetchHandler(acme(), { base: "/api", open: ["schema"], authenticate });
    const invalid = await get(schemaOpen, { authorization: "Bearer x" });
    expect(invalid.status).toBe(401);
    expect(((await invalid.json()) as { error: unknown }).error).toMatchObject({ code: "AUTHENTICATION_REQUIRED", reason: "INVALID" });
    expect((await get(schemaOpen)).status).toBe(200);
    const closed = fetchHandler(acme(), { base: "/api", authenticate });
    const anonymous = await get(closed);
    expect(anonymous.status).toBe(401);
    expect(((await anonymous.json()) as { error: unknown }).error).toMatchObject({ reason: "MISSING" });
    expect((await get(closed, { authorization: "Bearer t" })).status).toBe(200);
  });
});

describe("constraints and registries", () => {
  test("an argument at its default is not given, and `then` is no member of a constraint", async () => {
    const tool = acme();
    const listed = await tool.handle("http", { operation: "member_list", arguments: { team: "core", limit: 50, all: true } });
    expect(error(listed)).toBeUndefined();
    const both = await tool.handle("http", { operation: "member_list", arguments: { team: "core", limit: 20, all: true } });
    expect(error(both)).toMatchObject({ reason: "CONSTRAINT" });
    expect(JSON.stringify(tool.catalog("http").operations.get("schema")?.document["constraints"])).not.toContain('"then"');
  });

  test("a tool with no warning has an empty warnings registry; a warning code is unknown without `expected`", async () => {
    const quiet = defineTool({
      name: "quiet",
      version: "1.0.0",
      level: "L1",
      operations: [
        defineOperation(
          { operation: "ping", summary: "Ping", effect: "read", input: z.object({}), outputs: [report("Pong", z.object({ ok: z.boolean() }))], examples: [{}] },
          () => Effect.succeed({ ok: true }),
        ),
      ],
    });
    const all = await quiet.handle("http", { operation: "schema", arguments: { warnings: true } });
    expect(all.kind === "envelope" ? all.envelope["data"] : undefined).toEqual({ kind: "warnings", warnings: [] });
    const one = await quiet.handle("http", { operation: "schema", arguments: { warning: "X" } });
    expect(error(one)).toMatchObject({ code: "INPUT_INVALID", reason: "INVALID_VALUE", field: "/warning" });
    expect((error(one) as JsonObject)["expected"]).toBeUndefined();
  });
});

describe("a path outside the base tells no more than an unknown route (Table T10)", () => {
  const send = (fetch: (request: Request) => Promise<Response>, headers: Record<string, string> = {}) =>
    fetch(new Request("https://acme.example/other", { method: "POST", headers }));
  const authenticated = fetchHandler(acme(), {
    base: "/api",
    open: ["schema"],
    authenticate: (request) =>
      request.headers.get("authorization") === null ? { missing: { message: "no credential", reason: "MISSING" } } : { caller: "c" },
  });

  test("without a caller it is 401 MISSING, listing nothing", async () => {
    const answer = await send(authenticated);
    expect(answer.status).toBe(401);
    const { error } = (await answer.json()) as { error: Record<string, unknown> };
    expect(error).toMatchObject({ code: "AUTHENTICATION_REQUIRED", reason: "MISSING" });
    expect(error["expected"]).toBeUndefined();
  });

  test("a caller, or a deployment open to anyone, gets 404 with the operation ids", async () => {
    for (const answer of [await send(authenticated, { authorization: "Bearer t" }), await send(fetchHandler(acme(), { base: "/api" }))]) {
      expect(answer.status).toBe(404);
      const { error } = (await answer.json()) as { error: Record<string, unknown> };
      expect(error).toMatchObject({ code: "OPERATION_NOT_FOUND" });
      expect(error["expected"]).toContain("member");
      expect(error["expected"]).not.toContain("member_show");
    }
  });

  test("its method is judged first, as for any route", async () => {
    expect((await authenticated(new Request("https://acme.example/other"))).status).toBe(405);
  });
});
