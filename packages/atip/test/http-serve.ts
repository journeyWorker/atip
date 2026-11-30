#!/usr/bin/env bun
/**
 * `acme` (test/acme.ts) served over HTTP by the package's `fetchHandler` behind `Bun.serve`: the subject of the
 * cross-implementation run of `atip check --binding http` (the checker of crates/atip-check against the TypeScript
 * adapter). It listens on a free port of the loopback interface under the base `/api` and prints its base URL once it
 * listens; `Authorization: Bearer example-token` is the credential, and `schema` and `skills_show` answer without one.
 * The world is the one every recorded session of examples/2 starts from, kept in memory for the life of the process.
 *
 *   atip check --bin packages/atip/test/http-serve.ts --binding http --fixture packages/atip/test/acme-http.fixture.json
 */
import { writeSync } from "node:fs";
import { fetchHandler } from "../src/index.ts";
import { acme } from "./acme.ts";

const credential = "Bearer example-token";

const handler = fetchHandler(acme(), {
  base: "/api",
  open: ["schema", "skills_show"],
  challenge: 'Bearer realm="acme"',
  authenticate: (request) => {
    const presented = request.headers.get("authorization");
    if (presented === null) return { missing: { message: "the request has no credential", reason: "MISSING" } };
    return presented === credential
      ? { caller: "example" }
      : { refused: { message: "the credential is not one acme issued", reason: "INVALID" } };
  },
});

const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: handler });
// written at once: the checker reads the base URL from this line, and console.log to a pipe may wait in a buffer
writeSync(1, `acme serves ${server.url.origin}/api\n`);
