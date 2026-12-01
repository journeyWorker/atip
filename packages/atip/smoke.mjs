// The built package as a user loads it: `node smoke.mjs` and `bun smoke.mjs` after `bun run build` (CI runs both).
// It defines the README's `acme` tool from dist/ through the package's own name, once in zod and once in Effect Schema,
// and asks it over the three bindings.
import { strict as assert } from "node:assert";
import { Effect, Schema } from "effect";
import { z } from "zod";
import { defineError, defineOperation, defineTool, fetchHandler, mcpHandler, report, runCli } from "@journeykit/atip";
import { reserved as effectReserved } from "@journeykit/atip/effect";
import { envelopeProblems, schemaAnswerProblems } from "@journeykit/atip/validate";
import { reserved as zodReserved } from "@journeykit/atip/zod";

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
// MCP 2026-07-28 (D52): every request carries its protocol version and the client in params._meta
const listed = await mcp.handle({
  jsonrpc: "2.0",
  id: 1,
  method: "tools/list",
  params: {
    _meta: {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientCapabilities": {},
      "io.modelcontextprotocol/clientInfo": { name: "smoke", version: "1.0.0" },
    },
  },
});
assert.deepEqual(
  listed.result.tools.map((tool) => tool.name),
  ["read", "write", "destructive"],
);
console.log(`smoke: ${typeof Bun === "undefined" ? `node ${process.version}` : `bun ${Bun.version}`} ok`);

// The same tool in Effect Schema, with a reserved argument from @journeykit/atip/effect: the same answers.
const effectAcme = defineTool({
  name: "acme",
  version: "1.0.0",
  level: "L1",
  groups: { member: "Members of the roster" },
  operations: [
    defineOperation(
      {
        operation: "member_show",
        summary: "Show one member",
        effect: "read",
        input: Schema.Struct({
          number: Schema.Int.annotate({ description: "The member's number", cli: { position: 0 } }),
          dryRun: effectReserved.dryRun,
        }),
        outputs: [report("Member", Schema.Struct({ number: Schema.Int, name: Schema.String }))],
        errors: [MemberNotFound],
        examples: [{ number: 7 }],
      },
      (args) =>
        args.number === 7
          ? Effect.succeed({ number: 7, name: "Ada" })
          : MemberNotFound.fail({ message: `no member ${args.number}`, field: "/number" }),
    ),
  ],
});
stdout = "";
assert.equal(await runCli(effectAcme, ["member", "show", "7", "--json"], io), 0);
assert.deepEqual(JSON.parse(stdout).data, { number: 7, name: "Ada" });
stdout = "";
assert.equal(await runCli(effectAcme, ["member", "show", "8", "--json"], io), 2);
assert.equal(JSON.parse(stdout).error.code, "MEMBER_NOT_FOUND");
assert.equal(typeof zodReserved.dryRun.safeParse, "function");
console.log(`smoke (Effect Schema): ${typeof Bun === "undefined" ? `node ${process.version}` : `bun ${Bun.version}`} ok`);
