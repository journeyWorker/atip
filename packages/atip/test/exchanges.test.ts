/**
 * Every recorded exchange of examples/{cli,http,mcp} replayed against `acme` through the package's adapters, once with
 * zod schemas (test/acme.ts) and once with Effect Schema (test/acme-effect.ts): the same exit and stdout, the same
 * status, headers and body, the same JSON-RPC response and progress notifications. Each session file starts from a
 * fresh tool; `SETUPS` changes acme's world between two requests where the recording's world changed. Documents compare
 * as JSON, member order aside. The Effect acme publishes some output schemas otherwise than the recording; its answers
 * are compared without the output schemas, which test/catalog.test.ts compares with their differences named.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { fetchHandler, mcpHandler, renderCliStep, renderHttpStep, renderMcpStep, runCli, type StepLike } from "../src/index.ts";
import { type JsonObject, sortedJson } from "../src/json.ts";

/** A `--input=<json>` word with its members in key order; any other word as it is. */
function inputWordAsJson(word: string): string {
  if (!word.startsWith("--input=")) return word;
  const sorted = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(sorted)
      : value !== null && typeof value === "object"
        ? Object.fromEntries(Object.entries(value).toSorted(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, sorted(v)]))
        : value;
  try {
    return `--input=${JSON.stringify(sorted(JSON.parse(word.slice("--input=".length))))}`;
  } catch {
    return word;
  }
}
import { acme, type AcmeWorld, newWorld } from "./acme.ts";
import { acmeEffect } from "./acme-effect.ts";
import { acmeSchemas } from "./acme-schemas.ts";

const EXAMPLES = new URL("../../../examples/", import.meta.url);

interface Exchange {
  readonly request: JsonObject;
  readonly response: JsonObject;
  readonly notifications?: ReadonlyArray<JsonObject>;
  /** The request is the rendering of `meta.next[next]` (or the hint) of the answer of exchange `exchange`. */
  readonly from?: { readonly exchange: number; readonly next?: number; readonly hint?: boolean };
}
interface Session {
  readonly binding: "cli" | "http" | "mcp";
  readonly base?: string;
  readonly transport?: string;
  /** The `Authorization` values the deployment accepts and the operations open to a request without a caller. */
  readonly authentication?: { readonly credentials: ReadonlyArray<string>; readonly open: ReadonlyArray<string> };
  readonly exchanges: ReadonlyArray<Exchange>;
}

/** The world changes a recording made between two of its requests: `<binding>/<file>#<exchange>`. */
const SETUPS: Readonly<Record<string, (world: AcmeWorld) => void>> = {
  // the second batch: member 7 untagged again, member 8 gone
  "cli/batch.json#1": (world) => {
    world.tagged.clear();
    world.tagged.set("7", []);
  },
  // the worker ends d-7f3a between the two looks at its task
  "mcp/tasks.json#2": (world) => {
    world.deployEnded = true;
  },
};

const sessions = (binding: string): ReadonlyArray<string> =>
  readdirSync(new URL(`${binding}/`, EXAMPLES))
    .filter((name) => name.endsWith(".json") && !name.startsWith("input-"))
    .toSorted();

const read = (binding: string, name: string): Session =>
  JSON.parse(readFileSync(new URL(`${binding}/${name}`, EXAMPLES), "utf8")) as Session;

const captureIo = () => {
  let out = "";
  return {
    io: {
      env: {},
      stdinIsTty: false,
      readStdin: async () => new Uint8Array(),
      readFile: async (path: string) => {
        throw new Error(`no file ${path}`);
      },
      stdout: (chunk: string | Uint8Array) => {
        out += typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk);
      },
      stderr: () => {},
    },
    stdout: () => out,
  };
};

const same = (actual: unknown, expected: unknown, where: string, view: (document: unknown) => unknown = (document) => document) =>
  expect(sortedJson(view(actual)), where).toBe(sortedJson(view(expected)));

/**
 * A document without acme's output schemas, wherever an answer carries them: the named schemas of a `schemas` answer
 * (all but `Input`) and the operations' components of the OpenAPI document.
 */
const withoutOutputSchemas = (document: unknown): unknown => {
  if (Array.isArray(document)) return document.map(withoutOutputSchemas);
  if (typeof document !== "object" || document === null) return document;
  const out: Record<string, unknown> = Object.fromEntries(Object.entries(document).map(([key, value]) => [key, withoutOutputSchemas(value)]));
  const operation = out["operation"];
  const schemas = out["schemas"];
  if (out["kind"] === "schemas" && typeof operation === "string" && typeof schemas === "object" && schemas !== null)
    out["schemas"] = Object.fromEntries(Object.entries(schemas).filter(([name]) => acmeSchemas[operation]?.[name] === undefined));
  if (out["openapi"] !== undefined) {
    const components = out["components"] as { schemas: Record<string, unknown> };
    out["components"] = {
      ...components,
      schemas: Object.fromEntries(
        Object.entries(components.schemas).filter(([key]) => {
          // `<operation id>.<schema name>`: the operation id may hold a dot, the schema name does not
          const dot = key.lastIndexOf(".");
          return acmeSchemas[key.slice(0, dot)]?.[key.slice(dot + 1)] === undefined;
        }),
      ),
    };
  }
  return out;
};

/** An envelope without the `x-` members of its `meta`: the deployment's own (a request id), which no tool is asked to reproduce. */
const withoutExtensions = (envelope: unknown): unknown => {
  if (typeof envelope !== "object" || envelope === null || !("meta" in envelope) || typeof envelope.meta !== "object" || envelope.meta === null) return envelope;
  return { ...envelope, meta: Object.fromEntries(Object.entries(envelope.meta).filter(([name]) => !name.startsWith("x-"))) };
};

/** The events of a server-sent stream: each `event:` name and its `data:` line parsed; any other line kept as it is. */
const events = (text: string): ReadonlyArray<unknown> =>
  text
    .split("\n\n")
    .filter((block) => block !== "")
    .map((block) =>
      block.split("\n").map((line) => (line.startsWith("data: ") ? { data: JSON.parse(line.slice(6)) as unknown } : line)),
    );

/** A JSON-RPC message with the JSON text it carries (a result's text block, a progress message) parsed. */
const parsedMcp = (message: unknown): unknown =>
  JSON.parse(JSON.stringify(message), (key, value: unknown) =>
    (key === "text" || key === "message") && typeof value === "string" && /^[{[]/.test(value) ? (JSON.parse(value) as unknown) : value,
  );

for (const [library, make, view] of [
  ["zod", acme, (document: unknown) => document],
  ["Effect Schema", acmeEffect, withoutOutputSchemas],
] as const)
for (const binding of ["cli", "http", "mcp"] as const)
  describe(`${library}: examples/${binding}`, () => {
    for (const name of sessions(binding))
      test(name, async () => {
        const session = read(binding, name);
        const world = newWorld();
        const tool = make(world);
        const fetch = fetchHandler(tool, {
          base: session.base ?? "",
          challenge: 'Bearer realm="acme"',
          // the recordings' deployment tags every discovery answer with the surface version
          cache: { maxAge: 60, etag: () => 'W/"v1"' },
          open: session.authentication?.open ?? [],
          authenticate: (request) => {
            const credential = request.headers.get("authorization");
            if (credential === null)
              return { missing: { message: "the request has no credential", reason: "MISSING" } };
            return (session.authentication?.credentials ?? []).includes(credential)
              ? { caller: "example" }
              : { refused: { message: "the credential has expired", reason: "EXPIRED", hint: { text: "obtain a new token" } } };
          },
        });
        // the recordings' deployment keeps a task for a day and asks for a poll every two seconds
        const mcp = mcpHandler(tool, { stdio: session.transport === "stdio", tasks: { ttlMs: 86_400_000, pollIntervalMs: 2000 } });
        for (const [index, exchange] of session.exchanges.entries()) {
          SETUPS[`${binding}/${name}#${index}`]?.(world);
          const where = `${binding}/${name} exchange ${index}`;
          const { request, response } = exchange;
          if (exchange.from !== undefined) {
            // the request a caller makes by following the step (Table T9): the package's renderer gives the same
            const source = session.exchanges[exchange.from.exchange]?.response ?? {};
            const envelope = (
              binding === "cli"
                ? (source["stdout"] as ReadonlyArray<JsonObject>).at(-1)
                : binding === "http"
                  ? source["body"]
                  : (source["result"] as JsonObject)["structuredContent"]
            ) as unknown as { meta: { next?: ReadonlyArray<StepLike> }; error?: { hint?: StepLike } };
            const step = (exchange.from.hint ? envelope.error?.hint : envelope.meta.next?.[exchange.from.next ?? 0]) as StepLike;
            const rendered =
              binding === "cli"
                ? renderCliStep(tool.catalog("cli"), step)
                : binding === "http"
                  ? (({ method, path, body }) => ({ method, path, body: body ?? {} }))(renderHttpStep(tool.catalog("http"), step, session.base ?? ""))
                  : renderMcpStep(tool.catalog("mcp", session.transport === "stdio"), step);
            const actual =
              binding === "cli"
                ? request["argv"]
                : binding === "http"
                  ? { method: request["method"], path: request["path"], body: request["body"] ?? {} }
                  : { name: (request["params"] as JsonObject)["name"], arguments: (request["params"] as JsonObject)["arguments"] };
            // the members inside a CLI `--input=<json>` word carry no meaning (binding-cli 7.4): the word is compared as parsed JSON
            const asJson = (value: unknown) => (binding === "cli" ? (value as ReadonlyArray<string>).map(inputWordAsJson) : value);
            same(asJson(rendered), asJson(actual), `${where} rendering of the step it follows`);
          }
          if (binding === "cli") {
            const capture = captureIo();
            const exit = await runCli(tool, request["argv"] as ReadonlyArray<string>, capture.io);
            const lines = capture.stdout().split("\n").filter((line) => line !== "");
            for (const line of lines) expect(line, where).toBe(JSON.stringify(JSON.parse(line)));
            same(lines.map((line) => JSON.parse(line)), response["stdout"], where, view);
            expect(exit, where).toBe(response["exit"] as number);
          } else if (binding === "http") {
            const method = request["method"] as string;
            const body = request["body"];
            const sent = body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body);
            // a GET or HEAD cannot carry a body in a constructed Request: its declared length stands for the body it sent
            const bodiless = method === "GET" || method === "HEAD";
            const payload = bodiless ? undefined : sent;
            const written = (request["headers"] ?? {}) as Record<string, string>;
            // an example that states no length sends its body chunked; a constructed Request states nothing itself
            const headers = {
              ...(bodiless && sent !== undefined ? { "content-length": String(new TextEncoder().encode(sent).length) } : {}),
              ...(payload === undefined || "content-length" in written ? {} : { "transfer-encoding": "chunked" }),
              ...written,
            };
            const answer = await fetch(
              new Request(`https://acme.example${request["path"] as string}`, { method, headers, ...(payload === undefined ? {} : { body: payload }) }),
            );
            expect(answer.status, where).toBe(response["status"] as number);
            for (const [header, value] of Object.entries((response["headers"] ?? {}) as Record<string, string>))
              expect(answer.headers.get(header), `${where} header ${header}`).toBe(value);
            const text = await answer.text();
            if (answer.headers.get("content-type") === "text/event-stream") same(events(text), events(response["body"] as string), where);
            else {
              if (method === "HEAD" || response["body"] === undefined) expect(text, where).toBe("");
              else {
                expect(text, where).toBe(JSON.stringify(JSON.parse(text)));
                same(withoutExtensions(JSON.parse(text)), withoutExtensions(response["body"]), where, view);
              }
            }
          } else {
            const notifications: Array<JsonObject> = [];
            const answer = await mcp.handle(request, (notification) => notifications.push(notification));
            same(parsedMcp(answer), parsedMcp(response), where, view);
            same(notifications.map(parsedMcp), (exchange.notifications ?? []).map(parsedMcp), `${where} notifications`);
          }
        }
      });
  });
