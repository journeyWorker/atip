# D51. Operations take zod or Effect Schema; atip needs no JSON Schema validator

Date: 2026-12-01 · Version: `@journeykit/atip` 0.3.0 (unreleased) · Where: `packages/atip`, `approaches/typescript.md`; amends D47

> 내가 zod 를 얘기한건 ajv 가 무겁고 필요없다고 생각해서야. zod, effect schema 로 다 되는데 왜 ajv 가 필요한거지 했던거고.
> effect-schema 도 받아야지.

D47's point was to remove ajv, a separate JSON Schema validator that atip does not need. It did not choose zod over
Effect Schema.

- **Operation declarations.** `@journeykit/atip` takes the input and output schemas of an operation from zod or from
  Effect Schema. Both reach the package through the Standard Schema and Standard JSON Schema interfaces: zod 4
  implements them, and Effect 4 provides them through `Schema.toStandardSchemaV1` and
  `Schema.toStandardJSONSchemaV1`. The published JSON Schemas come from the schema's own JSON Schema form.
- **atip's own wire shapes.** These are the envelope, the error and the catalog documents. They keep one
  implementation inside the package, so the package carries no second copy.
- **No ajv.** No JSON Schema validator is a dependency of the package, the scripts or the tests.

An Effect service such as another tool of the team or the team's HTTP product keeps its Effect Schemas. It does not rewrite them in zod.
