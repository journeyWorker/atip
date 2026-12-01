# Annex S: operation design and self-description rules (`atip/2`, 2.0.0-draft)

Normative at L1, where `spec/core.md` 4.5 and 12 refer to it. S1 constrains the collections, operations and arguments a
tool exposes on any binding; S2 lists the core rules every `schema` answer satisfies beyond
`schema/catalog.schema.json`. Command-line design rules and CLI-specific catalog rules live in `spec/binding-cli.md` 9.

## S1. Operation and argument design

1. **Collections, standard verbs and actions.** Operations are `[collection "."] verb` (`spec/core.md` 4.1.1). A
   collection is a plural kebab-case noun naming items the tool stores and can list (`members`, `plan-items`), or a
   singular kebab-case noun when declared `singleton: true` (`quota`, `profile`). The five standard verbs (`list`,
   `get`, `create`, `update`, `delete`) have fixed shapes and meanings (`spec/core.md` 4.1.5); a tool uses `get` (never
   `show`) to read one item and `delete` (never `rm` or `remove`) to delete one item. A custom action verb (`tag`,
   `purge`, `contest`) is used only when none of the five standard verbs fits, and declares `on: "collection"` or
   `on: "item"`. A root operation has no collection (`schema`, `lint`, `build`) and never invents a collection to hang
   from. No argument changes an operation's effect class or makes it another action with its own arguments; such a mode
   is its own operation. Views of the same data (`fields`, `where`, `sort`, `include`, paging), waiting (`wait`,
   `timeout`), preview and commit (`commit`, `planDigest`), dry run (`dryRun`), and a declared output variant are not
   modes.
2. **Identifiers (`id`, `parent`, and bare-noun arguments).** An operation on one item (`get`, `update`, `delete`, or an
   action with `on: "item"`) of a non-singleton collection takes the reserved argument `id`; every operation of a
   collection with a `parent` takes the reserved argument `parent` (`spec/core.md` 4.1.2, 4.3.1). Both match
   `^[A-Za-z0-9._~-]+$`, neither is `.` or `..`, and an `id` never equals the verb of an action on its collection
   (`spec/core.md` 4.1.3 rule R2). Other identifier arguments are bare camelCase nouns (`change`, `run`, `finding`); no
   argument name ends in `Id` (`spec/core.md` 4.1.4).
3. **One meaning per argument name.** Within a tool an argument name has one value type and meaning across operations;
   only `required`, the default and a subset of a shared enum may differ. This holds tool-wide for a shared argument
   (`spec/core.md` 12.3), whose name an argument of an operation's own keeps with its value type, and for a `boolean`
   argument (or one with `cli.count`); for any other argument it holds within a collection (or across root operations).
   Across collections a name MAY mean different things, and on the CLI the two sides then use different `cli.valueName`
   placeholders (`spec/binding-cli.md` 9.1); the same name with the same `cli.valueName` (or default value name) means
   one thing in every collection.
4. **No silent coercion or ignored arguments.** An unknown operation, argument, query field, operator, sort field,
   relation or enum value is refused before any effect, with `expected` and `suggestions` (and for an unknown or missing
   argument, `expected` lists every declared argument name of the operation, `spec/core.md` 6.1.1); nothing is
   auto-corrected. An argument an operation cannot honour with the others is refused by pointer rather than being
   ignored.
5. **Clean cutovers.** A renamed or removed collection, operation or argument is not kept as an alias; a removed
   spelling MAY be recognised only to refuse it (`OPERATION_NOT_FOUND` or `INPUT_INVALID`) with the replacement as
   `hint`.
6. **Times and durations.** Times are RFC 3339 (a bare `YYYY-MM-DD` MAY mean UTC midnight). A duration string is one or
   more `<integer><unit>` pairs, units `ms`, `s`, `m`, `h`, `d` in decreasing order (`90s`, `1h30m`); a bare integer in
   a duration string means seconds.

## S2. Self-description rules

Every `schema` answer satisfies the rules below. An operation's full argument set is its own argument objects, the
shared tree arguments and reserved arguments it names by string, and the reserved arguments its document implies
(`fields` when an output declares `fields`, `spec/core.md` 12.5.1).

1. **Collections, collision rules (R1–R5), nesting and standard verbs.** Every operation with a `<collection>.<verb>` id
   has its `<collection>` declared in `tree.collections` and a corresponding collection document (`spec/core.md` 12.3,
   12.4). The catalog satisfies `spec/core.md` 4.1.2 and 4.1.3:
   - Nesting has at most one level: if a collection declares `parent`, that parent collection exists in
     `tree.collections`, has no `parent` of its own, and is not `singleton: true`. Every operation of a collection with a
     `parent` includes `"parent"` (required) in its full argument set.
   - A collection with `singleton: true` offers only `get`, `update` and actions with `on: "collection"`, is never a
     `parent`, and its operations do not take the reserved `id` argument.
   - Standard verbs match `spec/core.md` 4.1.5: `list` and `get` have `effect: "read"`; `create` has `effect: "write"`;
     `update` and `delete` have `effect: "write"` or `"destructive"`; `get`, `update`, `delete` and any action with
     `on: "item"` on a non-singleton collection include `"id"` (required) in their full argument set; `delete` takes no
     arguments other than `id` (and `parent` when the collection has a parent), control arguments (`commit`,
     `planDigest`) and `idempotencyKey` (never `dryRun`); `dryRun` is declared only on `write` operations whose HTTP
     method carries a body (`create`, `update`, a `write` action or a `write` root operation, `spec/core.md` 7.6); a
     `list` output's schema is an object requiring `items` (an array of the collection's item schema, where a
     collection's item object is described by its declared `item` schema or otherwise by its `get` operation's output
     schema, and `skills` declares no `item`, `spec/core.md` 4.1.5, 12.4, 12.8); every action on a collection declares
     `on` (`"collection"` or `"item"`) in both its tree entry and its operation document, and standard verbs and root
     operations omit `on`.
   - **R1:** No root operation id equals any collection name in `tree.collections`.
   - **R2:** No example or default `id` equals the verb of an action with `on: "collection"` on that collection, and no
     example or default `parent` equals the verb of an action with `on: "collection"` on the parent collection.
   - **R3:** For any collection, no action with `on: "item"` has a verb equal to the name of a child collection whose
     `parent` is that collection.
   - **R4:** Every collection name in `tree.collections` is unique in the tool.
   - **R5:** `schema` is the sole root self-description operation (no collection is named `schema` and no other
     operation starts with `schema.`), and `skills` is the reserved guide collection: a tool defines no other operation
     or collection named `skills`, defines no operation in `skills` other than `skills.list` and `skills.get` at L2, and
     defines no child collection with `parent: "skills"` (`spec/core.md` 4.1.3, 12.8).
2. **Schema references.** Every `schemaRef`, `eventRef` and `#/schemas/<Name>` reference in `Input` names a member of
   `schemas` in the `schemas` answer (`spec/core.md` 12.6), by membership (`false` is a valid schema). The `schemas`
   answer holds exactly the schemas reachable from the operation's `outputs` and `Input` via `#/schemas/<Name>`, plus
   `Input` itself (which no `schemaRef` or `eventRef` takes) and `rejects` when the operation declares `validators`.
   Every member compiles under JSON Schema draft 2020-12; no two outputs share a `schemaRef`.
3. **Derived `Input` and layered query schemas.** The `Input` schema in the `schemas` answer equals the schema derived
   from the operation's full argument set (`spec/core.md` 4.2.2, 12.6): `{type: "object", additionalProperties: false,
   properties, required?}`, with one property per argument from its `valueType`, `repeatable`, `possibleValues`,
   `domain`, `help` (as `description`) and `default` (or `{"$ref": "#/schemas/Where"}` for `where` and
   `{"$ref": "#/schemas/Include"}` for `include`, `spec/annex-query.md` Q6), and `required` listing the required
   arguments. When the operation accepts `where` or `include`, the layered `Where*` and `Include` schemas in `schemas`
   equal the derivation from the collection's `query` registry (`spec/annex-query.md` Q6).
4. **Defaults, `in` values, domains and `query`.** An `enum` default is in `possibleValues`; an `in` value in a
   constraint is a valid value of its argument within its `domain`, never on a `boolean` argument (or one with
   `cli.count`); a `domain` keeps to its `valueType`'s profile and bounds (`spec/annex-domains.md`) and holds for any
   non-null default. In a collection's `query` registry (`spec/annex-query.md` Q1–Q5), each field's `name` is a valid
   Annex F1 path into the collection's item schema, its `operators` is a non-empty subset of Q1's table for its type,
   a `repeatable: true` field is not `sortable: true`, each entry of `defaultSort` names a `sortable: true` field (or
   `id`) with an optional `-` and no duplicate field, each relation in `relations` names a target `collection` in the
   catalog and an optional member of the collection's item schema, `maxLimit` on a relation is required when
   `many: true` and forbidden otherwise, and `limits` declares positive integers for `depth`, `conditions`, `listItems`
   and `maxLimit`.
5. **Constraints and implied members.** Every argument name and `code` of a constraint resolves (`code` in `errors` or
   implied); no relation is stated twice; an operation document lists neither an implied code nor an implied argument
   (`spec/core.md` 12.5.1, 12.5.2).
6. **Effect, `idempotency` and `async`.** `idempotency` is present exactly for `write` and `destructive` operations (and
   for `delete` is never `"appends"`); `async` is present only on an operation whose `async.monitor` names a `read`
   operation in the same catalog, one that requires no argument other than `id` (`spec/core.md` 9.1).
7. **Outputs.** Outputs are told apart pairwise by `when` (or `batch` on the CLI, `spec/binding-cli.md` 9.2); at most
   one has neither.
8. **Reserved arguments.** A listed reserved argument (`spec/core.md` 4.3.1) has its fixed shape (`id` and `parent` are
   `string` with `domain.pattern` `^[A-Za-z0-9._~-]+$`; `where` and `include` are `json`; `sort` and `fields` are
   repeatable `string`; `commit`, `all`, `dryRun`, `wait` are `boolean`; `planDigest`, `cursor`, `timeout` are `string`;
   `idempotencyKey` is `string` with `domain.pattern` `^[!-~]{1,255}$`; `limit` is `integer` with `minimum: 1`, and
   `maximum: query.limits.maxLimit` when the collection declares `query`). No operation defines an argument named
   `json`, `input`, `help` or `version`.
9. **Unique argument names.** Argument names are unique within an operation's full argument set.
10. **Field selection (`fields`).** An output's `fields` is consistent: its cut nodes (including any declared relations
    in `query.relations`) are projectable (`spec/annex-fields.md` F5, `spec/annex-query.md` Q5); `records` is `""` (or
    `"/items"` on a `list` output) or leads through declared object members; `default` ⊆ `paths`; `keep` and `paths`
    are disjoint; every path names a declared member and goes through arrays only with `[]`.
11. **Examples.** Every entry of `examples` in an operation document is an input document that validates against the
    operation's derived `Input` schema (and any `Where`/`Include` schemas it references) and satisfies the dot-segment
    and R2 rules for `id` and `parent`, the query profile rules of `spec/annex-query.md`, and every declared constraint
    and validator (`spec/core.md` 12.5).
12. **Validators and `rejects`.** A validator names arguments of the operation; its `code` is in `errors` (or implied)
    with `refused: true` in the error registry; each entry of `rejects` in the `schemas` answer is a non-empty list of
    input documents (one list per validator, in the operation document's order) where every document validates against
    `Input`, satisfies every declared constraint, and is not in `examples`.
13. **Registries.** In an `errors` answer a code appears once and is at most 63 characters (`spec/core.md` 6.2.1), a
    core code has its fixed `refused`, `retryable` and `verdict` (`spec/core.md` 6.4.1), a reason appears once within
    its code, every non-core code follows the code grammar and matches its condition's `refused` and default `retryable`
    (`spec/core.md` 6.2), and `verdict: true` appears only on a `FAILED` code (`UNVERIFIABLE` is a verdict by
    definition, `spec/core.md` 6.5.1); in a `warnings` answer a code appears once.
14. **Field path spelling.** A field path writes a member in brackets exactly when its name is not an identifier; a
    map-key path extends a declared map path by one key (`spec/annex-fields.md` F1, F3).
15. **Omitted defaults and shared arguments.** A document carries only what its declared minor defines (`spec/core.md`
    13.5), and no member has its default value (`spec/core.md` 12.5.2). Every string entry in an operation's `arguments`
    names a shared argument in `tree.arguments` or a reserved argument the document does not imply; every shared
    argument in `tree.arguments` is named by at least one operation; and a string reference and an object never give
    the same argument twice.
16. **Binding projection.** On a binding without a shared file system (always on HTTP, and on MCP unless served over
    stdio), no operation in the catalog has an argument with `valueType: "path"` (`spec/core.md` 12.2.2). On every
    binding other than the CLI, no argument in the catalog carries `cli` (`spec/core.md` 12.5.1).
17. **Schema dialect subset.** Every JSON Schema a catalog publishes, in outputs, events, domains and the `schemas`
    answer, stays within the subset of draft 2020-12 that tools such as zod read: no `if`, `then` or `else`, no
    `unevaluatedProperties` or `unevaluatedItems`, and no `dependentRequired`, `dependentSchemas` or `dependencies`. A
    conditional rule is a `oneOf` of closed branches.
