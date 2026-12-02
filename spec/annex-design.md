# Annex S: operation design and self-description rules (`atip/2`, 2.0.0-draft)

Normative at L1, where `ATIP-0022` 7 refers to it. S1 moved to `ATIP-0027`. S2 lists the core rules every `schema` answer satisfies beyond
`schema/catalog.schema.json`. Command-line design rules and CLI-specific catalog rules live in `spec/binding-cli.md` 9.

## S1. Operation and argument design

1. Moved to `ATIP-0027` 1.1, but for what `ATIP-0018` 1.2 and 1.5 state.
2. Moved to `ATIP-0027` 1.2.
3. Moved to `ATIP-0027` 1.3.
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
16. Moved to `ATIP-0025` 4.
17. Moved to `ATIP-0022` 7.
