# Annex S: operation design and self-description rules (`atip/2`, 2.0.0-draft)

Normative at L1, where `spec/core.md` 4.5 and 12 refer to it. S1 constrains the collections, operations and arguments a
tool exposes on any binding; S2 lists the core rules every `schema` answer satisfies beyond
`schema/catalog.schema.json`. Command-line design rules and CLI-specific catalog rules live in `spec/binding-cli.md` 9.

## S1. Operation and argument design

1. **Collections, standard verbs and actions.** Operations are `[collection "."] verb` (ATIP-0018 1.1). A
   collection is a plural kebab-case noun naming items the tool stores and can list (`members`, `plan-items`), or a
   singular kebab-case noun when declared `singleton: true` (`quota`, `profile`). The five standard verbs (`list`,
   `get`, `create`, `update`, `delete`) have fixed shapes and meanings (ATIP-0018 1.5); a tool uses `get` (never
   `show`) to read one item and `delete` (never `rm` or `remove`) to delete one item. A custom action verb (`tag`,
   `purge`, `contest`) is used only when none of the five standard verbs fits, and declares `on: "collection"` or
   `on: "item"`. A root operation has no collection (`schema`, `lint`, `build`) and never invents a collection to hang
   from. No argument changes an operation's effect class or makes it another action with its own arguments; such a mode
   is its own operation. Views of the same data (`fields`, `where`, `sort`, `include`, paging), waiting (`wait`,
   `timeout`), preview and commit (`commit`, `planDigest`), dry run (`dryRun`), and a declared output variant are not
   modes.
2. **Identifiers (`id`, `parent`, and bare-noun arguments).** An operation on one item (`get`, `update`, `delete`, or an
   action with `on: "item"`) of a non-singleton collection takes the reserved argument `id`; every operation of a
   collection with a `parent` takes the reserved argument `parent` (ATIP-0018 1.2, ATIP-0019 4.1). Both match
   `^[A-Za-z0-9._~-]+$`, neither is `.` or `..`, and an `id` never equals the verb of an action on its collection
   (ATIP-0018 1.3 rule R2). Other identifier arguments are bare camelCase nouns (`change`, `run`, `finding`); no
   argument name ends in `Id` (ATIP-0018 1.4).
3. **One meaning per argument name.** Within a tool an argument name has one value type and meaning across operations;
   only `required`, the default and a subset of a shared enum may differ. This holds tool-wide for a shared argument
   (`spec/core.md` 12.3), whose name an argument of an operation's own keeps with its value type, and for a `boolean`
   argument (or one with `cli.count`); for any other argument it holds within a collection (or across root operations).
   Across collections a name MAY mean different things, and on the CLI the two sides then use different `cli.valueName`
   placeholders (`spec/binding-cli.md` 9.1); the same name with the same `cli.valueName` (or default value name) means
   one thing in every collection.
4. **No silent coercion or ignored arguments.** An unknown operation, argument, query field, operator, sort field,
   relation or enum value is refused before any effect, with `expected` and `suggestions` (and for an unknown or missing
   argument, `expected` lists every declared argument name of the operation, ATIP-0002 1.1); nothing is
   auto-corrected. An argument an operation cannot honour with the others is refused by pointer rather than being
   ignored.
5. Moved to `ATIP-0004` 4.
6. Moved to `ATIP-0019` 7.1.

## S2. Self-description rules

Every `schema` answer satisfies the rules below. An operation's full argument set is its own argument objects, the
shared tree arguments and reserved arguments it names by string, and the reserved arguments its document implies
(`fields` when an output declares `fields`, ATIP-0019 5.1).

1. Moved to `ATIP-0018` 2.
2. **Schema references.** Every `schemaRef`, `eventRef` and `#/schemas/<Name>` reference in `Input` names a member of
   `schemas` in the `schemas` answer (`spec/core.md` 12.6), by membership (`false` is a valid schema). The `schemas`
   answer holds exactly the schemas reachable from the operation's `outputs` and `Input` via `#/schemas/<Name>`, plus
   `Input` itself (which no `schemaRef` or `eventRef` takes) and `rejects` when the operation declares `validators`.
   Every member compiles under JSON Schema draft 2020-12; no two outputs share a `schemaRef`.
3. Moved to `ATIP-0019` 8.
4. **Defaults, `in` values, domains and `query`.** The first sentence moved to `ATIP-0020` 4.1. In a collection's `query` registry (`spec/annex-query.md` Q1–Q5), each field's `name` is a valid
   Annex F1 path into the collection's item schema, its `operators` is a non-empty subset of Q1's table for its type,
   a `repeatable: true` field is not `sortable: true`, each entry of `defaultSort` names a `sortable: true` field (or
   `id`) with an optional `-` and no duplicate field, each relation in `relations` names a target `collection` in the
   catalog and an optional member of the collection's item schema, `maxLimit` on a relation is required when
   `many: true` and forbidden otherwise, and `limits` declares positive integers for `depth`, `conditions`, `listItems`
   and `maxLimit`.
5. **Constraints and implied members.** Every argument name and `code` of a constraint resolves (`code` in `errors` or
   implied); no relation is stated twice; an operation document lists neither an implied code nor an implied argument
   (ATIP-0019 5.1, `spec/core.md` 12.5.2).
6. Moved to `ATIP-0008` 4.
7. **Outputs.** Outputs are told apart pairwise by `when` (or `batch` on the CLI, `spec/binding-cli.md` 9.2); at most
   one has neither.
8. Moved to `ATIP-0019` 8.
9. Moved to `ATIP-0019` 8.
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
13. Moved to `ATIP-0002` 7.
14. **Field path spelling.** A field path writes a member in brackets exactly when its name is not an identifier; a
    map-key path extends a declared map path by one key (`spec/annex-fields.md` F1, F3).
15. **Omitted defaults and shared arguments.** A document carries only what its declared minor defines (ATIP-0004 2.4), and no member has its default value (`spec/core.md` 12.5.2). Every string entry in an operation's `arguments`
    names a shared argument in `tree.arguments` or a reserved argument the document does not imply; every shared
    argument in `tree.arguments` is named by at least one operation; and a string reference and an object never give
    the same argument twice.
16. **Binding projection.** On a binding without a shared file system (always on HTTP, and on MCP unless served over
    stdio), no operation in the catalog has an argument with `valueType: "path"` (`spec/core.md` 12.2.2). On every
    binding other than the CLI, no argument in the catalog carries `cli` (ATIP-0019 5.1).
17. **Schema dialect subset.** Every JSON Schema a catalog publishes, in outputs, events, domains and the `schemas`
    answer, stays within the subset of draft 2020-12 that tools such as zod read: no `if`, `then` or `else`, no
    `unevaluatedProperties` or `unevaluatedItems`, and no `dependentRequired`, `dependentSchemas` or `dependencies`. A
    conditional rule is a `oneOf` of closed branches.
