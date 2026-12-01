/**
 * What the recorded exchanges do not show: the CLI's `--input` framing, conflicts, comma lists, help and text mode;
 * HTTP size bounds; MCP framing errors and the stdio transport; a constraint; a plan digest the package computes.
 */
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { z } from "zod";
import { defineOperation, defineTool, fetchHandler, mcpHandler, PLAN_DIGEST_PATTERN, report, runCli } from "../src/index.ts";
import { reserved } from "../src/zod.ts";
import { acme } from "./acme.ts";

const cli = async (argv: ReadonlyArray<string>, options: { stdin?: string; tty?: boolean } = {}) => {
  let stdout = "";
  let stderr = "";
  const exit = await runCli(acme(), argv, {
    env: {},
    stdinIsTty: options.tty ?? false,
    readStdin: async () => new TextEncoder().encode(options.stdin ?? ""),
    readFile: async () => {
      throw new Error("no file");
    },
    stdout: (chunk) => {
      stdout += typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk);
    },
    stderr: (chunk) => {
      stderr += chunk;
    },
  });
  const error = () => (JSON.parse(stdout) as { error: Record<string, unknown> }).error;
  return { exit, stdout, stderr, error };
};

describe("CLI", () => {
  test("a control argument inside --input is refused by pointer", async () => {
    const run = await cli(["member", "list", '--input={"team":"core","limit":2}', "--json"]);
    expect(run.exit).toBe(2);
    expect(run.error()).toMatchObject({ code: "INPUT_INVALID", reason: "CONTROL_IN_DOCUMENT", field: "/limit" });
  });

  test("argv and --input that disagree are INPUT_CONFLICT", async () => {
    const run = await cli(["member", "list", "-t", "core", '--input={"team":"ops"}', "--json"]);
    expect(run.exit).toBe(2);
    expect(run.error()).toMatchObject({ code: "INPUT_CONFLICT", field: "/team" });
  });

  test("an empty piece of a comma list is refused", async () => {
    const run = await cli(["member", "select", "-t", "core", "--tag", "lead,,oncall", "--json"]);
    expect(run.error()).toMatchObject({ code: "INPUT_INVALID", reason: "INVALID_VALUE", field: "/tag/1", received: "" });
  });

  test("an atMostOne constraint names the argument to drop", async () => {
    const run = await cli(["member", "list", "-t", "core", "--limit", "2", "--all", "--json"]);
    expect(run.error()).toMatchObject({ code: "INPUT_INVALID", reason: "CONSTRAINT", field: "/all" });
  });

  test("an undeclared short option is a syntax refusal", async () => {
    const run = await cli(["member", "list", "-x", "--json"]);
    expect(run.error()).toMatchObject({ code: "INPUT_INVALID", reason: "SYNTAX", field: "" });
  });

  test("a batch from NDJSON on stdin runs every item", async () => {
    const run = await cli(["member", "tag", "--input", "-", "--json"], { stdin: '{"number":7,"tag":"core"}\n{"number":8,"tag":"lead"}\n' });
    expect(run.exit).toBe(0);
    expect(JSON.parse(run.stdout).data.items.map((item: { status: string }) => item.status)).toEqual(["written", "unchanged"]);
  });

  test("--input - on a terminal is refused", async () => {
    const run = await cli(["member", "show", "--input", "-", "--json"], { tty: true });
    expect(run.error()).toMatchObject({ code: "INPUT_INVALID", field: "" });
    expect(run.error()["message"]).toContain("terminal");
  });

  test("the root help names schema and skills show on its first line", async () => {
    const run = await cli(["--help"]);
    expect(run.exit).toBe(0);
    expect(run.stdout.split("\n")[0]).toContain("`acme schema --json`");
    expect(run.stdout.split("\n")[0]).toContain("`acme skills show`");
  });

  test("--help with --json resolves the words, then points to schema", async () => {
    const run = await cli(["member", "list", "--help", "--json"]);
    expect(run.exit).toBe(2);
    expect(run.error()).toMatchObject({
      code: "INPUT_INVALID",
      field: "",
      hint: { operation: "schema", arguments: { operation: "member_list" } },
    });
    expect((await cli(["member", "lst", "--help", "--json"])).error()["code"]).toBe("OPERATION_NOT_FOUND");
  });

  test("text mode: a refusal prints nothing on stdout and the message on stderr", async () => {
    const run = await cli(["member", "show", "41"]);
    expect(run.exit).toBe(2);
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain("no member has number 41");
  });

  test("--version prints the tool and its version", async () => {
    expect((await cli(["--version"])).stdout).toBe("acme 1.0.0\n");
  });
});

describe("HTTP", () => {
  const fetch = fetchHandler(acme(), { base: "/api" });
  const post = (path: string, body: string) =>
    fetch(new Request(`https://acme.example/api/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body }));

  test("a body over input.maxBytes is 413 before it is parsed", async () => {
    const answer = await post("member/show", `{"number":${"1".repeat(5000)}}`);
    expect(answer.status).toBe(413);
    expect(((await answer.json()) as { error: unknown }).error).toMatchObject({ code: "INPUT_TOO_LARGE", field: "" });
  });

  test("an empty body is the empty input document", async () => {
    const answer = await post("deploy/history", "");
    expect(answer.status).toBe(400);
    expect(((await answer.json()) as { error: unknown }).error).toMatchObject({ reason: "MISSING_ARGUMENT", field: "/group" });
  });
});

describe("MCP", () => {
  const mcp = mcpHandler(acme(), { stdio: true });

  test("both MCP eras: initialize agrees on 2025-11-25 only, and 2026-07-28 is served from _meta without a handshake", async () => {
    const initialized = await mcp.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2026-07-28", capabilities: {} } });
    expect(initialized).toMatchObject({ result: { protocolVersion: "2025-11-25" } });
    const meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28" };
    const discovered = await mcp.handle({ jsonrpc: "2.0", id: 2, method: "server/discover", params: { _meta: meta } });
    expect(discovered).toMatchObject({ result: { supportedVersions: ["2026-07-28", "2025-11-25"], resultType: "complete" } });
    const instructions = (discovered?.["result"] as { instructions: string }).instructions;
    expect(instructions).toBe((initialized?.["result"] as { instructions: string }).instructions);
    const call = (id: number, extra: object) =>
      mcp.handle({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "read", arguments: { operation: "member_show", arguments: { number: 7 } }, ...extra } });
    const now = await call(3, { _meta: meta });
    const then = await call(4, {});
    expect(now?.["result"]).toEqual({ ...(then?.["result"] as object), resultType: "complete" });
    const listed = await mcp.handle({ jsonrpc: "2.0", id: 5, method: "tools/list", params: { _meta: meta } });
    expect(listed).toMatchObject({ result: { resultType: "complete", cacheScope: "private" } });
    expect(await mcp.handle({ jsonrpc: "2.0", id: 6, method: "tools/list", params: { _meta: { "io.modelcontextprotocol/protocolVersion": "1900-01-01" } } })).toMatchObject({
      error: { code: -32022, data: { supported: ["2026-07-28", "2025-11-25"], requested: "1900-01-01" } },
    });
    expect(await mcp.handle({ jsonrpc: "2.0", id: 7, method: "ping", params: { _meta: meta } })).toMatchObject({ error: { code: -32601 } });
  });

  test("framing errors are JSON-RPC errors", async () => {
    expect(await mcp.handle("{not json")).toMatchObject({ error: { code: -32700 } });
    expect(await mcp.handle({ jsonrpc: "2.0", id: 1, method: "resources/list" })).toMatchObject({ error: { code: -32601 } });
    expect(await mcp.handle({ jsonrpc: "2.0", method: "notifications/initialized" })).toBeUndefined();
  });

  test("stdio carries one message per line, notifications first", async () => {
    const lines: Array<string> = [];
    const input = async function* () {
      yield '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"write","arguments":{"operation":"build","arguments":{"verbose":1}},"_meta":{"progressToken":7}}}\n';
    };
    await mcp.serveStdio(input(), (line) => lines.push(line));
    expect(lines.map((line) => JSON.parse(line).method ?? "response")).toEqual([
      "notifications/progress",
      "notifications/progress",
      "notifications/progress",
      "response",
    ]);
  });

  test("tools/list is the three effect tools", async () => {
    const listed = (await mcp.handle({ jsonrpc: "2.0", id: 1, method: "tools/list" })) as { result: { tools: ReadonlyArray<{ name: string; annotations: unknown }> } };
    expect(listed.result.tools.map((tool) => [tool.name, tool.annotations])).toEqual([
      ["read", { readOnlyHint: true }],
      ["write", { readOnlyHint: false, destructiveHint: false, idempotentHint: false }],
      ["destructive", { readOnlyHint: false, destructiveHint: true, idempotentHint: false }],
    ]);
  });

  test("an operation through another effect's tool is WRONG_TOOL", async () => {
    const answer = (await mcp.handle({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "read", arguments: { operation: "member_purge", arguments: { team: "core", before: "2020-01-01" } } },
    })) as { result: { isError: boolean; structuredContent: { error: unknown } } };
    expect(answer.result.isError).toBe(true);
    expect(answer.result.structuredContent.error).toMatchObject({
      code: "INPUT_INVALID",
      reason: "WRONG_TOOL",
      refused: true,
      field: "/operation",
      hint: { text: "call member_purge through the destructive tool", operation: "member_purge", arguments: { team: "core", before: "2020-01-01" } },
    });
  });

  test("arguments that are not an object are refused, and only an omitted one is {}", async () => {
    for (const [given, received] of [[[], []], ["bad", "bad"], [null, undefined]] as const) {
      const answer = (await mcp.handle({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "read", arguments: { operation: "schema", arguments: given } },
      })) as { result: { isError: boolean; structuredContent: { error: Record<string, unknown>; meta: { operation?: string } } } };
      expect(answer.result.isError).toBe(true);
      expect(answer.result.structuredContent.error).toMatchObject({ code: "INPUT_INVALID", reason: "NOT_OBJECT", refused: true, field: "/arguments" });
      expect(answer.result.structuredContent.error["received"]).toEqual(received);
      expect(answer.result.structuredContent.meta.operation).toBe("schema");
    }
    const wrong = (await mcp.handle({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "read", arguments: { operation: "member_purge", arguments: [] } },
    })) as { result: { structuredContent: { error: { reason: string } } } };
    expect(wrong.result.structuredContent.error.reason).toBe("WRONG_TOOL");
    const omitted = (await mcp.handle({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "read", arguments: { operation: "schema" } } })) as {
      result: { isError: boolean };
    };
    expect(omitted.result.isError).toBe(false);
  });

  test("discovery is read with the schema operation", async () => {
    const answer = (await mcp.handle({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "read", arguments: { operation: "schema" } } })) as {
      result: { structuredContent: { data: { kind: string; binding: string } } };
    };
    expect(answer.result.structuredContent.data).toMatchObject({ kind: "tree", binding: "mcp" });
  });
});

describe("preview and commit", () => {
  let records = 3;
  const purge = defineOperation(
    {
      operation: "log_purge",
      summary: "Delete the log",
      effect: "destructive",
      idempotency: "replay-safe",
      input: z.object({ commit: reserved.commit, planDigest: reserved.planDigest }),
      outputs: [report("Purged", z.object({ committed: z.boolean(), records: z.int() }))],
      examples: [{}],
    },
    {
      plan: () => Effect.succeed({ data: { records }, effects: [{ action: "delete", target: "log" }] }),
      commit: () => Effect.sync(() => ({ records: 0 })),
    },
  );
  const tool = defineTool({ name: "logs", version: "0.1.0", level: "L1", groups: { log: "The log" }, operations: [purge] });

  test("the package computes the digest, and a changed plan is stale", async () => {
    const preview = await tool.handle("http", { operation: "log_purge", arguments: {} });
    const envelope = preview.kind === "envelope" ? preview.envelope : {};
    const digest = (envelope["data"] as { planDigest: string }).planDigest;
    expect(digest).toMatch(new RegExp(PLAN_DIGEST_PATTERN));
    records = 4;
    const stale = await tool.handle("http", { operation: "log_purge", arguments: { commit: true, planDigest: digest } });
    expect(stale.kind === "envelope" && stale.envelope["error"]).toMatchObject({ code: "PLAN_STALE", field: "/planDigest" });
    const again = await tool.handle("http", { operation: "log_purge", arguments: {} });
    const fresh = ((again.kind === "envelope" ? again.envelope : {})["data"] as { planDigest: string }).planDigest;
    const done = await tool.handle("http", { operation: "log_purge", arguments: { commit: true, planDigest: fresh } });
    expect(done.kind === "envelope" && done.envelope["data"]).toEqual({ records: 0, committed: true });
  });
});
