/**
 * A guide's full material on MCP (binding-mcp 5.3), which the recorded session of examples/mcp/skills.json does not
 * show: a second file `references/full.md`, listed in the skill's manifest and read as a resource.
 */
import { expect, test } from "bun:test";
import { Effect } from "effect";
import { z } from "zod";
import { defineOperation, defineTool, type JsonObject, mcpHandler, report } from "../src/index.ts";

const META = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} };

test("a guide with full material serves it as skill://<id>/references/full.md", async () => {
  const tool = defineTool({
    name: "notes",
    version: "1.0.0",
    level: "L2",
    surface: "v1",
    operations: [
      defineOperation(
        { operation: "ping", summary: "Answer pong", effect: "read", input: z.object({}), outputs: [report("Pong", z.object({}))], examples: [{}] },
        () => Effect.succeed({}),
      ),
    ],
    guides: [{ id: "notes", description: "How to use notes", text: "Short.", full: "Long, with every detail." }],
  });
  const mcp = mcpHandler(tool);
  const request = async (method: string, params: JsonObject = {}) =>
    ((await mcp.handle({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: META } })) as { result: JsonObject })["result"];
  const skill = await request("skills/get", { uri: "skill://notes" });
  expect((skill["resources"] as ReadonlyArray<JsonObject>).map((file) => file["uri"])).toEqual([
    "skill://notes/SKILL.md",
    "skill://notes/references/full.md",
  ]);
  const read = await request("resources/read", { uri: "skill://notes/references/full.md" });
  expect(read["contents"]).toEqual([{ uri: "skill://notes/references/full.md", mimeType: "text/markdown", text: "Long, with every detail." }]);
});
