**Confirmed 2026-12-01.** Asked how far zod goes, the owner chose zod for every schema on the TypeScript side. The
wire shapes (envelope, error, registry rows, `schema` documents) are written in zod, and `@journeykit/atip/validate`
and `scripts/check.ts` validate with them. `defineCommand` takes a zod object as its input in place of an Effect Schema
`Struct`. `schema/*.json` stays the normative shape for Rust and other languages, and a test holds the zod shapes and
the JSON Schemas to the same verdict on every example.
