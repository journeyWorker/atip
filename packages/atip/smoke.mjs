// The built package as a user loads it: `node smoke.mjs` and `bun smoke.mjs` after `bun run build` (CI runs both).
// It defines the README's `acme` tool from dist/ through the package's own name and asks it over the three bindings.
import { strict as assert } from "node:assert";
import { Effect } from "effect";
import { z } from "zod";
import { defineError, defineOperation, defineTool, fetchHandler, mcpHandler, report, runCli } from "@journeykit/atip";
import { envelopeProblems, schemaAnswerProblems } from "@journeykit/atip/validate";

const MemberNotFound = defineError({
  code: "MEMBER_NOT_FOUND",
  meaning: "No member has this number",
  fix: "List the members with member_list",
});

const memberShow = defineOperation(
  {
    operation: "member_show",
    summary: "Show one member",
    effect: "read",
    input: z.object({ number: z.int().meta({ description: "The member's number", cli: { position: 0 } }) }),
    outputs: [report("Member", z.object({ number: z.int(), name: z.string() }))],
    errors: [MemberNotFound],
    examples: [{ number: 7 }],
  },
  (args) =>
    args.number === 7
      ? Effect.succeed({ number: 7, name: "Ada" })
      : MemberNotFound.fail({ message: `no member ${args.number}`, field: "/number" }),
);

const acme = defineTool({
  name: "acme",
  version: "1.0.0",
  level: "L1",
  groups: { member: "Members of the roster" },
  operations: [memberShow],
});

let stdout = "";
const io = {
  env: {},
  stdinIsTty: false,
  readStdin: async () => new Uint8Array(),
  readFile: async () => new Uint8Array(),
  stdout: (chunk) => {
    stdout += chunk;
  },
  stderr: () => {},
};
assert.equal(await runCli(acme, ["member", "show", "7", "--json"], io), 0);
const shown = JSON.parse(stdout);
assert.deepEqual(envelopeProblems(shown), []);
assert.deepEqual(shown.data, { number: 7, name: "Ada" });

stdout = "";
assert.equal(await runCli(acme, ["schema", "member_show", "--json"], io), 0);
assert.deepEqual(schemaAnswerProblems(JSON.parse(stdout)), []);

const http = fetchHandler(acme);
const refused = await http(
  new Request("http://localhost/member/show", { method: "POST", headers: { "content-type": "application/json" }, body: '{"number":8}' }),
);
assert.equal(refused.status, 404);

const mcp = mcpHandler(acme);
const listed = await mcp.handle({ jsonrpc: "2.0", id: 1, method: "tools/list" });
assert.deepEqual(
  listed.result.tools.map((tool) => tool.name),
  ["read", "write", "destructive"],
);
console.log(`smoke: ${typeof Bun === "undefined" ? `node ${process.version}` : `bun ${Bun.version}`} ok`);
