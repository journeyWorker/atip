# Annex S: operation design and self-description rules (`atip/2`, 2.0.0-draft)

Normative at L1, where `spec/core.md` 4.5 and `ATIP-0022` 7 refer to it. S1 constrains the collections, operations and arguments a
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
   (ATIP-0022 3.1), whose name an argument of an operation's own keeps with its value type, and for a `boolean`
   argument (or one with `cli.count`); for any other argument it holds within a collection (or across root operations).
   Across collections a name MAY mean different things, and on the CLI the two sides then use different `cli.valueName`
   placeholders (`spec/binding-cli.md` 9.1); the same name with the same `cli.valueName` (or default value name) means
   one thing in every collection.
4. Moved to `ATIP-0024` 2.1.
5. Moved to `ATIP-0004` 4.
6. Moved to `ATIP-0019` 7.1.

## S2. Self-description rules

Moved to `ATIP-0022` 7; it holds for every rule below.

1. Moved to `ATIP-0018` 2.
2. Moved to `ATIP-0022` 7.
3. Moved to `ATIP-0019` 8.
4. **Defaults, `in` values, domains and `query`.** The first sentence moved to `ATIP-0020` 4.1. In a collection's `query` registry (`spec/annex-query.md` Q1–Q5), each field's `name` is a valid
   Annex F1 path into the collection's item schema, its `operators` is a non-empty subset of Q1's table for its type,
   a `repeatable: true` field is not `sortable: true`, each entry of `defaultSort` names a `sortable: true` field (or
   `id`) with an optional `-` and no duplicate field, each relation in `relations` names a target `collection` in the
   catalog and an optional member of the collection's item schema, `maxLimit` on a relation is required when
   `many: true` and forbidden otherwise, and `limits` declares positive integers for `depth`, `conditions`, `listItems`
   and `maxLimit`.
5. Moved to `ATIP-0023` 2.
6. Moved to `ATIP-0008` 4.
7. Moved to `ATIP-0022` 7.
8. Moved to `ATIP-0019` 8.
9. Moved to `ATIP-0019` 8.
10. **Field selection (`fields`).** An output's `fields` is consistent: its cut nodes (including any declared relations
    in `query.relations`) are projectable (`spec/annex-fields.md` F5, `spec/annex-query.md` Q5); `records` is `""` (or
    `"/items"` on a `list` output) or leads through declared object members; `default` ⊆ `paths`; `keep` and `paths`
    are disjoint; every path names a declared member and goes through arrays only with `[]`.
11. Moved to `ATIP-0022` 7.
12. Moved to `ATIP-0023` 2.
13. Moved to `ATIP-0002` 7.
14. **Field path spelling.** A field path writes a member in brackets exactly when its name is not an identifier; a
    map-key path extends a declared map path by one key (`spec/annex-fields.md` F1, F3).
15. Moved to `ATIP-0022` 7.
16. **Binding projection.** On a binding without a shared file system (always on HTTP, and on MCP unless served over
    stdio), no operation in the catalog has an argument with `valueType: "path"` (`spec/core.md` 12.2.2). On every
    binding other than the CLI, no argument in the catalog carries `cli` (ATIP-0019 5.1).
17. Moved to `ATIP-0022` 7.
