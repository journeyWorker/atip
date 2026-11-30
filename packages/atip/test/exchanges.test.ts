/**
 * Every recorded exchange of examples/2/{cli,http,mcp} replayed against `acme` (test/acme.ts) through the package's
 * adapters: the same exit and stdout, the same status, headers and body, the same JSON-RPC response and progress
 * notifications. Each session file starts from a fresh tool; `SETUPS` changes acme's world between two requests where
 * the recording's world changed. Documents compare as JSON, member order aside.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { fetchHandler, mcpHandler, runCli } from "../src/index.ts";
import { type JsonObject, sortedJson } from "../src/json.ts";
import { acme, type AcmeWorld, newWorld } from "./acme.ts";

const EXAMPLES = new URL("../../../examples/2/", import.meta.url);

interface Exchange {
  readonly request: JsonObject;
  readonly response: JsonObject;
  readonly notifications?: ReadonlyArray<JsonObject>;
}
interface Session {
  readonly binding: "cli" | "http" | "mcp";
  readonly base?: string;
  readonly transport?: string;
  readonly exchanges: ReadonlyArray<Exchange>;
}

/** The world changes a recording made between two of its requests: `<binding>/<file>#<exchange>`. */
const SETUPS: Readonly<Record<string, (world: AcmeWorld) => void>> = {
  // the second batch: member 7 untagged again, member 8 gone
  "cli/batch.json#1": (world) => {
    world.tagged.clear();
    world.tagged.set(7, []);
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

const same = (actual: unknown, expected: unknown, where: string) => expect(sortedJson(actual), where).toBe(sortedJson(expected));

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

for (const binding of ["cli", "http", "mcp"] as const)
  describe(`examples/2/${binding}`, () => {
    for (const name of sessions(binding))
      test(name, async () => {
        const session = read(binding, name);
        const world = newWorld();
        const tool = acme(world);
        const fetch = fetchHandler(tool, {
          base: session.base ?? "",
          challenge: 'Bearer realm="acme"',
          authenticate: (request) =>
            request.headers.get("authorization")?.startsWith("Bearer ")
              ? { caller: "example" }
              : { refused: { message: "the request has no credential", reason: "MISSING", hint: { text: "send an Authorization header with a bearer token" } } },
        });
        const mcp = mcpHandler(tool, { stdio: session.transport === "stdio" });
        for (const [index, exchange] of session.exchanges.entries()) {
          SETUPS[`${binding}/${name}#${index}`]?.(world);
          const where = `${binding}/${name} exchange ${index}`;
          const { request, response } = exchange;
          if (binding === "cli") {
            const capture = captureIo();
            const exit = await runCli(tool, request["argv"] as ReadonlyArray<string>, capture.io);
            const lines = capture.stdout().split("\n").filter((line) => line !== "");
            for (const line of lines) expect(line, where).toBe(JSON.stringify(JSON.parse(line)));
            same(lines.map((line) => JSON.parse(line)), response["stdout"], where);
            expect(exit, where).toBe(response["exit"] as number);
          } else if (binding === "http") {
            const method = request["method"] as string;
            const body = request["body"];
            const answer = await fetch(
              new Request(`https://acme.example${request["path"] as string}`, {
                method,
                headers: (request["headers"] ?? {}) as Record<string, string>,
                ...(method === "GET" || body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
              }),
            );
            expect(answer.status, where).toBe(response["status"] as number);
            for (const [header, value] of Object.entries((response["headers"] ?? {}) as Record<string, string>))
              expect(answer.headers.get(header), `${where} header ${header}`).toBe(value);
            const text = await answer.text();
            if (answer.headers.get("content-type") === "text/event-stream") same(events(text), events(response["body"] as string), where);
            else {
              expect(text, where).toBe(JSON.stringify(JSON.parse(text)));
              same(JSON.parse(text), response["body"], where);
            }
          } else {
            const notifications: Array<JsonObject> = [];
            const answer = await mcp.handle(request, (notification) => notifications.push(notification));
            same(parsedMcp(answer), parsedMcp(response), where);
            same(notifications.map(parsedMcp), (exchange.notifications ?? []).map(parsedMcp), `${where} notifications`);
          }
        }
      });
  });
