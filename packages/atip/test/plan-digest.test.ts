import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { z } from "zod";
import { canonicalJson, planDigest } from "../src/index.ts";

/** The specification's plan digest test vectors (spec 11.6), read in place from the repository's `examples/`. */
const VECTORS = join(import.meta.dir, "..", "..", "..", "examples", "plan-digest");

const Vector = z.object({ plan: z.unknown(), canonical: z.string(), digest: z.string() });
const decodeVector = (text: string) => Vector.parse(JSON.parse(text));

const files = readdirSync(VECTORS)
  .filter((name) => name.endsWith(".json"))
  .sort();

describe("the plan digest vectors (spec 11.6)", () => {
  test("canonicalJson and planDigest reproduce each vector's canonical text and digest", async () => {
    expect(files.length).toBeGreaterThanOrEqual(9);
    for (const name of files) {
      const vector = decodeVector(readFileSync(join(VECTORS, name), "utf8"));
      expect(canonicalJson(vector.plan), `${name} canonical`).toBe(vector.canonical);
      expect(await Effect.runPromise(planDigest(vector.plan)), `${name} digest`).toBe(
        vector.digest,
      );
    }
  });
});
