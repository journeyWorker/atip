/**
 * Idempotency keys (core 7.4): a repeat returns the first answer, a refusal frees the key, and a first request whose
 * outcome is unknown (its handler broke after it was entered) keeps the key reserved: a repeat reconciles, or is refused
 * with the operation's `REQUIRED` code naming the inspection step (step 5). No request waiting on a key waits forever.
 */
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { z } from "zod";
import {
  defineError,
  defineOperation,
  defineTool,
  type IdempotencyStore,
  type JsonObject,
  memoryIdempotencyStore,
  planDigest as planDigestOf,
  type Reconciled,
  report,
} from "../src/index.ts";
import { reserved } from "../src/zod.ts";

const error = (answer: { kind: string; envelope?: JsonObject }) => (answer.kind === "envelope" ? answer.envelope?.["error"] : undefined);
const data = (answer: { kind: string; envelope?: JsonObject }) => (answer.kind === "envelope" ? answer.envelope?.["data"] : undefined);
const meta = (answer: { kind: string; envelope?: JsonObject }) => (answer.kind === "envelope" ? answer.envelope?.["meta"] : undefined);

const Busy = defineError({ code: "QUEUE_UNAVAILABLE", meaning: "The queue is busy", fix: "Repeat later" });
const Unreconciled = defineError({
  code: "JOB_RECONCILIATION_REQUIRED",
  meaning: "The first request with this key may have started the job, and nothing says whether it did",
  fix: "See the job list; start the job with a new key only if it is not there",
});

const start = { operation: "job_start", arguments: { idempotencyKey: "k1" } };

describe("a replay-safe operation", () => {
  /** A tool whose replay-safe `job_start` waits for `gate`, then answers what `next` holds for that call. */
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

  test("a refusal frees the key: a waiter runs the request itself", async () => {
    const gate = Promise.withResolvers<void>();
    const outcomes: Array<"refuse" | "run"> = ["refuse", "run"];
    const jobs = tool("jobs", memoryIdempotencyStore(), () => outcomes.shift() ?? "run", gate.promise);
    const first = jobs.handle("http", start);
    const waiter = jobs.handle("http", start);
    gate.resolve();
    expect(error(await first)).toMatchObject({ code: "QUEUE_UNAVAILABLE", refused: true });
    expect(data(await waiter)).toEqual({ tool: "jobs" });
  });

  test("a throw frees the key, since running it again is safe: a waiter runs it, and a repeat replays that answer", async () => {
    const outcomes: Array<"throw" | "run"> = ["throw", "run", "throw"];
    const jobs = tool("jobs", memoryIdempotencyStore(), () => outcomes.shift() ?? "run");
    const [first, waiter] = await Promise.all([jobs.handle("http", start), jobs.handle("http", start)]);
    expect(error(first)).toMatchObject({ code: "INTERNAL", refused: false });
    expect(data(waiter)).toEqual({ tool: "jobs" });
    expect(data(await jobs.handle("http", start))).toEqual({ tool: "jobs" });
  });

  test("a key is scoped to the tool: two tools on one store do not replay each other", async () => {
    const store = memoryIdempotencyStore();
    expect(data(await tool("alpha", store, () => "run").handle("http", start))).toEqual({ tool: "alpha" });
    expect(data(await tool("beta", store, () => "run").handle("http", start))).toEqual({ tool: "beta" });
  });
});

describe("an unknown outcome keeps the key (core 7.4 step 5)", () => {
  /**
   * A tool whose `job_start` appends: it counts its effect, then breaks when `world.broken` is `true` (`"before"`:
   * it breaks before it counts); `reconcile` is what the operation's reconciler finds, a few milliseconds after it is
   * asked, if it has one. `job_list` is the inspection operation.
   */
  const jobsTool = (
    world: { effects: number; broken: boolean | "before"; gate?: Promise<void> },
    reconcile?: () => Reconciled<{ readonly job: number }>,
  ) =>
    defineTool({
      name: "jobs",
      version: "1.0.0",
      level: "L1",
      groups: { job: "Jobs" },
      idempotency: memoryIdempotencyStore(),
      operations: [
        defineOperation(
          {
            operation: "job_start",
            summary: "Start a job",
            effect: "write",
            idempotency: "appends",
            input: z.object({ idempotencyKey: reserved.idempotencyKey }),
            outputs: [report("Started", z.object({ job: z.int() }))],
            reconciliation: {
              error: Unreconciled,
              inspect: () => ({ operation: "job_list", arguments: {}, reason: "see whether the job was started" }),
              ...(reconcile === undefined ? {} : { reconcile: () => Effect.sleep("5 millis").pipe(Effect.map(() => reconcile())) }),
            },
            examples: [{}],
          },
          () =>
            Effect.gen(function* () {
              yield* Effect.promise(() => world.gate ?? Promise.resolve());
              if (world.broken === "before") throw new Error("the queue refused the connection");
              world.effects += 1;
              if (world.broken === true) throw new Error("the queue closed the connection");
              return { job: world.effects };
            }),
        ),
        defineOperation(
          { operation: "job_list", summary: "List the jobs", effect: "read", input: z.object({}), outputs: [report("Jobs", z.object({ jobs: z.int() }))], examples: [{}] },
          () => Effect.succeed({ jobs: world.effects }),
        ),
      ],
    });

  test("a repeat after a handler that broke past its effect is the REQUIRED refusal, and the effect ran once", async () => {
    const world = { effects: 0, broken: true };
    const jobs = jobsTool(world);
    expect(error(await jobs.handle("http", start))).toMatchObject({ code: "INTERNAL", refused: false });
    world.broken = false;
    for (const _ of [1, 2]) {
      const repeat = await jobs.handle("http", start);
      expect(error(repeat)).toEqual({
        code: "JOB_RECONCILIATION_REQUIRED",
        message: "the outcome of the first request with the key k1 is unknown, so the key stays reserved; nothing was started again",
        retryable: false,
        refused: true,
        field: "/idempotencyKey",
        hint: { text: "see whether the job was started", operation: "job_list", arguments: {} },
      });
      expect(meta(repeat)).toMatchObject({ next: [{ operation: "job_list", arguments: {}, reason: "see whether the job was started" }] });
    }
    expect(world.effects).toBe(1);
    // another key is another request
    expect(data(await jobs.handle("http", { operation: "job_start", arguments: { idempotencyKey: "k2" } }))).toEqual({ job: 2 });
  });

  test("requests waiting on the key are answered when it becomes unknown: none waits forever, none starts the work", async () => {
    const gate = Promise.withResolvers<void>();
    const world = { effects: 0, broken: true, gate: gate.promise };
    const jobs = jobsTool(world);
    const first = jobs.handle("http", start);
    const waiters = [jobs.handle("http", start), jobs.handle("http", start)];
    gate.resolve();
    expect(error(await first)).toMatchObject({ code: "INTERNAL" });
    for (const waiter of await Promise.all(waiters)) expect(error(waiter)).toMatchObject({ code: "JOB_RECONCILIATION_REQUIRED", refused: true });
    expect(world.effects).toBe(1);
  });

  test("a reconciler that finds the work done settles the key with that answer", async () => {
    const world = { effects: 0, broken: true };
    let asked = 0;
    const jobs = jobsTool(world, () => {
      asked += 1;
      return { outcome: "done", data: { job: world.effects } };
    });
    expect(error(await jobs.handle("http", start))).toMatchObject({ code: "INTERNAL" });
    expect(data(await jobs.handle("http", start))).toEqual({ job: 1 });
    expect(data(await jobs.handle("http", start))).toEqual({ job: 1 });
    expect([world.effects, asked]).toEqual([1, 1]);
  });

  test("a reconciler that finds the work never started frees the key, and the repeat runs it", async () => {
    const world = { effects: 0, broken: true };
    const jobs = jobsTool(world, () => {
      world.effects -= 1;
      return { outcome: "not-started" };
    });
    expect(error(await jobs.handle("http", start))).toMatchObject({ code: "INTERNAL" });
    world.broken = false;
    expect(data(await jobs.handle("http", start))).toEqual({ job: 1 });
    expect(data(await jobs.handle("http", start))).toEqual({ job: 1 });
    expect(world.effects).toBe(1);
  });

  test("a reconciler that still cannot tell is the REQUIRED refusal", async () => {
    const jobs = jobsTool({ effects: 0, broken: true }, () => ({ outcome: "unknown" }));
    await jobs.handle("http", start);
    expect(error(await jobs.handle("http", start))).toMatchObject({ code: "JOB_RECONCILIATION_REQUIRED" });
  });

  test("concurrent repeats of an unknown key: one claims it and runs the work never started, the others get its answer", async () => {
    const world: { effects: number; broken: boolean | "before" } = { effects: 0, broken: "before" };
    let asked = 0;
    const jobs = jobsTool(world, () => {
      asked += 1;
      return { outcome: "not-started" };
    });
    expect(error(await jobs.handle("http", start))).toMatchObject({ code: "INTERNAL" });
    world.broken = false;
    const repeats = await Promise.all(Array.from({ length: 6 }, () => jobs.handle("http", start)));
    for (const repeat of repeats) expect(data(repeat)).toEqual({ job: 1 });
    expect([world.effects, asked]).toEqual([1, 1]);
  });

  test("concurrent repeats a reconciler cannot settle are each answered, and none starts the work", async () => {
    const world = { effects: 0, broken: true };
    const jobs = jobsTool(world, () => ({ outcome: "unknown" }));
    await jobs.handle("http", start);
    world.broken = false;
    const repeats = await Promise.all(Array.from({ length: 6 }, () => jobs.handle("http", start)));
    for (const repeat of repeats) expect(error(repeat)).toMatchObject({ code: "JOB_RECONCILIATION_REQUIRED" });
    expect(world.effects).toBe(1);
  });
});

describe("a destructive operation's plan makes no effect (core 7.2)", () => {
  test("a defect in plan() frees the key: the retry with the same key commits", async () => {
    let broken = false;
    let deleted = 0;
    const effects = [{ action: "delete", target: "old.log" }];
    const tool = defineTool({
      name: "files",
      version: "1.0.0",
      level: "L1",
      groups: { file: "Files" },
      idempotency: memoryIdempotencyStore(),
      operations: [
        defineOperation(
          {
            operation: "file_purge",
            summary: "Delete the old files",
            effect: "destructive",
            idempotency: "replay-safe",
            input: z.object({ commit: reserved.commit, planDigest: reserved.planDigest, idempotencyKey: reserved.idempotencyKey }),
            outputs: [
              report("Purged", z.object({ committed: z.boolean(), planDigest: z.string().optional(), effects: z.array(z.object({})).optional(), deleted: z.int().optional() })),
            ],
            examples: [{}],
          },
          {
            plan: () => {
              if (broken) {
                broken = false;
                throw new Error("the listing broke");
              }
              return Effect.succeed({ data: {}, effects });
            },
            commit: () =>
              Effect.sync(() => {
                deleted += 1;
                return { deleted };
              }),
          },
        ),
      ],
    });
    // the digest covers the arguments of the preview, the key among them (core 7.5.2)
    const planDigest = planDigestOf({ operation: "file_purge", arguments: { idempotencyKey: "k1" }, effects, data: {} });
    broken = true;
    const commit = { operation: "file_purge", arguments: { commit: true, planDigest, idempotencyKey: "k1" } };
    expect(error(await tool.handle("http", commit))).toMatchObject({ code: "INTERNAL" });
    expect(data(await tool.handle("http", commit))).toMatchObject({ committed: true, deleted: 1 });
    expect(data(await tool.handle("http", commit))).toMatchObject({ committed: true, deleted: 1 });
    expect(deleted).toBe(1);
  });
});

describe("what defineOperation and defineTool refuse (core 7.4 step 5)", () => {
  const job = (spec: Record<string, unknown>) =>
    defineOperation(
      {
        operation: "job_start",
        summary: "Start a job",
        effect: "write",
        idempotency: "appends",
        input: z.object({ idempotencyKey: reserved.idempotencyKey }),
        outputs: [report("Started", z.object({ job: z.int() }))],
        examples: [{}],
        ...spec,
      },
      () => Effect.succeed({ job: 1 }),
    );

  test("an operation that takes idempotencyKey and is not replay-safe declares reconciliation", () => {
    expect(() => job({})).toThrow(/job_start: an operation that takes idempotencyKey and is not replay-safe declares reconciliation/);
  });

  test("its code has the condition REQUIRED", () => {
    expect(() => job({ reconciliation: { error: Busy, inspect: () => ({ operation: "job_list", arguments: {} }) } })).toThrow(
      /reconciliation.error QUEUE_UNAVAILABLE is a code whose condition is REQUIRED/,
    );
  });

  test("its inspection step names a read operation of the tool", () => {
    const operation = job({ reconciliation: { error: Unreconciled, inspect: () => ({ operation: "job_start", arguments: {} }) } });
    expect(() =>
      defineTool({ name: "jobs", version: "1.0.0", level: "L1", groups: { job: "Jobs" }, idempotency: memoryIdempotencyStore(), operations: [operation] }),
    ).toThrow(/job_start: reconciliation.inspect names job_start, which is no read operation of the tool/);
  });

  test("the code is in the operation's errors and the registry", () => {
    const operation = job({ reconciliation: { error: Unreconciled, inspect: () => ({ operation: "job_list", arguments: {} }) } });
    const list = defineOperation(
      { operation: "job_list", summary: "List the jobs", effect: "read", input: z.object({}), outputs: [report("Jobs", z.object({}))], examples: [{}] },
      () => Effect.succeed({}),
    );
    const catalog = defineTool({ name: "jobs", version: "1.0.0", level: "L1", groups: { job: "Jobs" }, idempotency: memoryIdempotencyStore(), operations: [operation, list] }).catalog("cli");
    expect(catalog.operations.get("job_start")?.document["errors"]).toEqual(["JOB_RECONCILIATION_REQUIRED"]);
    expect(catalog.errors.map((entry) => entry.code)).toContain("JOB_RECONCILIATION_REQUIRED");
  });
});
