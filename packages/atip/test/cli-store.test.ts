/**
 * The idempotency store of test/cli.ts, shared by processes through files: concurrent repeats of a key whose outcome
 * is unknown, each its own process, are each answered with the REQUIRED refusal, and none starts the work again.
 */
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CLI = new URL("./cli.ts", import.meta.url).pathname;
const argv = ["deploys", "create", "canary", "--idempotency-key", "release-43", "--json"];

const call = async (cwd: string) => {
  const child = Bun.spawn([CLI, ...argv], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    env: { PATH: process.env["PATH"] ?? "", HOME: cwd },
  });
  const [exit, stdout] = await Promise.all([child.exited, new Response(child.stdout).text()]);
  return {
    exit,
    envelope: JSON.parse(stdout.trim().split("\n").at(-1) ?? "null") as {
      error?: { code?: string };
    },
  };
};

test("concurrent repeats of an unknown key in several processes are each refused, and the work ran once", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "acme-cli-"));
  try {
    const first = await call(cwd);
    expect([first.exit, first.envelope.error?.code]).toEqual([1, "INTERNAL"]);
    const repeats = await Promise.all(Array.from({ length: 4 }, () => call(cwd)));
    for (const repeat of repeats)
      expect([repeat.exit, repeat.envelope.error?.code]).toEqual([2, "RECONCILIATION_REQUIRED"]);
    expect(JSON.parse(readFileSync(join(cwd, "acme-world.json"), "utf8")).canaryRecorded).toBe(1);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}, 30_000);
