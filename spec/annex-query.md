# Annex Q: query profile (`atip/2`, 2.0.0-draft)

Normative where `spec/core.md` 4.3.1, 8.3, 12.4 and 12.6 refer to it. This annex defines the reserved arguments
`where`, `sort` and `include` (`spec/core.md` 4.3.1, 8.3), the `query` registry a collection declares in its collection
document (`spec/core.md` 12.4), and the layered `Where` and `Include` JSON Schemas in an operation's `schemas` answer
(`spec/core.md` 12.6).

## Q1. Operators by value type

1. A collection that is queried declares `query` in its collection document (`spec/core.md` 12.4):
   `{defaultSort?, fields, relations?, limits}`. Each entry in `query.fields` declares a queryable field with `name` (an
   Annex F1 field path into the collection's item), `valueType` (default `"string"`), `possibleValues` (for `"enum"`),
   `domain` (`spec/annex-domains.md`), `repeatable` (default `false`), `operators` (a non-empty subset of the eleven
   comparison operators), `sortable` (default `false`), and `help`.
2. A field's declared `operators` MUST be a subset of the operators allowed for its `valueType` and `repeatable` setting
   in the table below; a catalog that declares an operator outside its row is invalid. A request that uses an operator
   not listed in the field's `operators` is refused with `INPUT_INVALID`, reason `OPERATOR_NOT_ALLOWED`, `field` set to
   the JSON Pointer of the operator (`"/where/role/$lt"`), and `expected` listing the field's declared `operators`.

| Queryable field | `$eq` `$ne` | `$in` `$nin` | `$lt` `$lte` `$gt` `$gte` | `$exists` | `$contains` | `$startsWith` |
|---|---|---|---|---|---|---|
| `string` | Yes | Yes | Only when `domain.format` is `"date"` or `"date-time"` (compared chronologically) | Yes | Yes (substring match) | Yes (prefix match) |
| `enum` | Yes | Yes | No | Yes | No | No |
| `integer`, `number` | Yes | Yes | Yes | Yes | No | No |
| `boolean` | Yes | No | No | Yes | No | No |
| Any of the above with `repeatable: true` | No | No | No | Yes | Yes (an element equals the value) | No |
| `path`, `json` | Never queryable | — | — | — | — | — |

3. **Operator operands.** Each comparison operator takes an operand of the following shape; an operand of any other
   shape is refused with `INPUT_INVALID`, reason `INVALID_VALUE`, and `field` pointing to the operand
   (`"/where/joinedAt/$gte"`):

| Operator | Required operand |
|---|---|
| `$eq`, `$ne`, `$lt`, `$lte`, `$gt`, `$gte`, or a bare scalar value | One scalar value of the field's `valueType`, satisfying its `possibleValues` and `domain` |
| `$in`, `$nin` | A non-empty array of unique scalar values of the field's `valueType`, each satisfying `possibleValues` and `domain` |
| `$exists` | `true` or `false` |
| `$contains` | On a `string` field, a non-empty string (`minLength: 1`); on a `repeatable: true` field, one scalar value of the element's `valueType`, satisfying `possibleValues` and `domain` |
| `$startsWith` | A non-empty string (`minLength: 1`) |

4. String comparisons (`$eq`, `$ne`, `$in`, `$nin`, `$contains`, `$startsWith`) compare Unicode code points
   case-sensitively.

## Q2. `null`, absence and empty values

1. **No `null` in `where`.** `null` anywhere inside `where` is refused with `INPUT_INVALID`, reason `INVALID_VALUE`, and
   `field` pointing to the `null` entry. Although `where` has `valueType: "json"`, the query profile forbids `null`.
2. **Testing for absence.** Absence of a field is queried with `{"<field>": {"$exists": false}}`. An item whose stored
   value for `<field>` is `null` counts as absent on every tool.
3. **Absent fields under other operators.** When a field is absent (or `null`) on an item, `$ne` and `$nin` match the
   item, and every other comparison operator (`$eq`, `$in`, `$lt`, `$lte`, `$gt`, `$gte`, `$contains`, `$startsWith`)
   does not match it.
4. **Empty `where`.** Only at the root of `where` (or at the root of `include.<relation>.where`), `{}` imposes no
   condition and is equivalent to omitting `where`.
5. **Empty operator arrays or objects.** `$and: []`, `$or: []`, `$not: {}`, an empty object `{}` as a member of `$and`
   or `$or` (`{"$and": [{}]}`), `$in: []`, `$nin: []` and an empty condition object `{}` for a field are refused with
   `INPUT_INVALID`, reason `INVALID_VALUE`, and `field` pointing to the empty array or object (in `where` and in
   `include.<relation>.where` alike).
6. **Conjunction of multiple keys.** Several comparison operators inside one field's condition object
   (`{"$gte": a, "$lt": b}`) and several keys inside one `where` object are joined with logical `and`.
7. **Bare values.** A bare value for a field (`{"role": "lead"}`) is shorthand for `{"role": {"$eq": "lead"}}` and MUST
   be a scalar (`string`, `number`, `boolean`). An object value for a field is always read as a condition object; an
   array value as a bare value is refused with `INPUT_INVALID`, reason `INVALID_VALUE` (callers use `$in` or
   `$contains`).
8. **Keys starting with `$`.** At the field level of a `where` object, the only valid keys starting with `$` are the
   logical operators `$and`, `$or` (each taking a non-empty array of `where` objects) and `$not` (taking a non-empty
   `where` object); any other key starting with `$` is refused with `INPUT_INVALID`, reason `OPERATOR_NOT_ALLOWED`,
   `expected` `["$and", "$or", "$not"]`. Any other unknown key at the field level is refused with `INPUT_INVALID`,
   reason `UNKNOWN_FIELD`, `expected` listing the collection's declared queryable field names. Inside a field's
   condition object, every key MUST be one of the field's declared comparison `operators`, and any other key is refused
   with `INPUT_INVALID`, reason `OPERATOR_NOT_ALLOWED`, `expected` listing the field's declared `operators`. A field
   path never starts with `$`.
9. **Caller authorisation.** Any filter condition the tool adds to enforce the authenticated caller's rights is joined
   with logical `and`; `where` narrows the result set and never widens it (`spec/core.md` 14.4).

## Q3. Counting against `limits`

`query.limits` is REQUIRED when `query` is declared and carries all four positive integer bounds: `depth`, `conditions`,
`listItems` and `maxLimit`. The tool checks `depth`, `listItems` and `conditions` on `where` (and each
`include.<relation>.where`) before reporting any `Input` schema validation error on `where`, so that a query exceeding
`depth`, `listItems` or `conditions` always answers `INPUT_TOO_LARGE` with reason `TOO_COMPLEX`, never `INPUT_INVALID`
(even though the unrolled `Where` schema in `Input` also bounds `depth` and `listItems`). Nothing is silently
truncated or clamped:

| Limit | What is counted | On violation |
|---|---|---|
| `conditions` | Every comparison operator applied to a field, with a bare scalar value counting as one `$eq` (`{"a": 1}` is `1`; `{"a": {"$gte": 1, "$lt": 5}}` is `2`). Logical operators (`$and`, `$or`, `$not`) add `0`. The count is summed across the top-level `where` and every `include.<relation>.where` in the request. | Refused with `INPUT_TOO_LARGE`, reason `TOO_COMPLEX`, `field` `"/where"` (or the `include.<relation>.where` pointer that exceeded the sum), `expected` `["<limits.conditions>"]`. |
| `depth` | The maximum number of logical operators (`$and`, `$or`, `$not`) along any path from the root of a `where` object to a field condition (a flat `where` with no logical operators has depth `0`; `{"$or": [{"$not": {"a": 1}}]}` has depth `2`). Each `include.<relation>.where` is counted separately against its target collection's `query.limits.depth`. | Refused with `INPUT_TOO_LARGE`, reason `TOO_COMPLEX`, `field` pointing to the `where` object (`"/where"` or `"/include/<relation>/where"`), `expected` `["<limits.depth>"]`. |
| `listItems` | The length of each `$in`, `$nin`, `$and` and `$or` array individually (against the `listItems` of the collection whose `where` holds that array). | Refused with `INPUT_TOO_LARGE`, reason `TOO_COMPLEX`, `field` pointing to the oversized array (`"/where/role/$in"`), `expected` `["<limits.listItems>"]`. |
| `maxLimit` | The value of the `limit` argument on the operation (and for a relation's `maxLimit`, the value of `include.<relation>.limit`). The derived `Input` schema carries `maxLimit` as `maximum` on `limit`. | Refused with `INPUT_INVALID`, reason `INVALID_VALUE`, `field` `"/limit"` (or `"/include/<relation>/limit"`), `expected` `["<maxLimit>"]`. |

## Q4. `sort`

1. **Entries.** Each element of `sort` is a field path declared with `sortable: true` in `query.fields` (or `"id"`),
   with an optional leading `-` indicating descending order (`"-joinedAt"`, `"name"`). A field path not declared
   `sortable: true` (other than `"id"`) is refused with `INPUT_INVALID`, reason `SORT_NOT_ALLOWED`, `field`
   `"/sort/<index>"`, and `expected` listing the sortable field names (`id` included). A field with `repeatable: true`
   is never sortable.
2. **No duplicate fields.** A field path MAY appear at most once in `sort`, regardless of direction; a second appearance
   such as `["-joinedAt", "joinedAt"]` is refused with `INPUT_INVALID`, reason `INVALID_VALUE`, `field` `"/sort/1"`.
3. **Total order via `id`.** `"id"` is always sortable. When the final entry of the effective sort order is neither
   `"id"` nor `"-id"`, the tool appends `"id"` (ascending) so that keyset pagination order is total.
4. **Default sort.** When `sort` is omitted or `[]`, the tool uses `query.defaultSort` (followed by `"id"` if
   `defaultSort` does not end with `"id"` or `"-id"`).
5. **Missing values.** In ascending order, items where the sort field is absent (or `null`) sort after every item that
   has a value; in descending order (`-`), they sort before every item that has a value.
6. **CLI representation.** On the CLI (`spec/binding-cli.md` 3.3), `--sort` declares `cli.commaList: true` and accepts
   comma-separated entries (`--sort=-joinedAt,name`, written joined with `=` when the first entry begins with `-`). A
   comma inside a bracketed field path key does not separate entries (`spec/annex-fields.md` F1).

## Q5. `include` and field selection

Each entry in `query.relations` declares `{name, collection, many?, maxLimit?, fields?}`: `name` is the member of the
collection's item that holds the related item(s); `collection` is the target collection in the catalog; `many` (boolean,
default `false`) states whether the member is an array of target items (`true`) or a single nullable target item
(`false`); `maxLimit` (positive integer, REQUIRED when `many: true` and forbidden when `many` is `false` or omitted,
with no default) bounds `include.<relation>.limit`; and `fields` (optional array of Annex F paths into the target
collection's item) narrows the selectable paths on that relation and serves as the default selection when
`include.<relation>.fields` is omitted. In the item's JSON Schema, each relation member is optional (not in `required`).

1. **Presence of relations.** A relation member named in the request's `include` object is present in each returned item
   regardless of what the top-level `fields` argument selects. A relation member not named in `include` is absent from
   each returned item, even if the top-level `fields` argument names it.
2. **Relation field selection.** `include.<relation>.fields` is an array of Annex F field paths into the target
   collection's item, restricted to the relation's declared `fields` when the relation declares `fields` (and otherwise
   to the target collection's selectable paths). When the request omits `include.<relation>.fields`, the effective
   selection for the relation is the relation's declared `fields` (or no selection when the relation declares none). An
   unknown or disallowed path in `include.<relation>.fields` is refused with `INPUT_INVALID`, reason `INVALID_VALUE`,
   `field` `"/include/<relation>/fields/<index>"`, and `expected` listing the selectable paths for that relation.
3. **Two independent scopes of projection and kept paths (`spec/annex-fields.md` F4 rule 1).** The top level of the
   output is projected if and only if the request gives `fields` or the output declares `fields.default`. Each relation
   named in `include` is projected if and only if it has an effective field selection (`include.<relation>.fields` or
   the relation's declared `fields`):
   - If the relation has an effective field selection, its kept paths are each selected path and each `keep` path of the
     target collection, prefixed by `<relation>[].` when `many: true` or `<relation>.` when `many: false`
     (`owners[].id`, `owners[].name`, or `owner.id`, `owner.name`). The relation member itself is then a proper ancestor
     of kept paths rather than a kept path, so by F4 rule 3 each related item keeps only its present members.
   - If the relation has no effective field selection, each related item is kept whole; when the top level is projected,
     the relation path itself (`owners` or `owner`) is added to the kept paths (F4 rule 2).
   - When a relation has an effective selection and there is **no** top-level selection (neither `fields` nor
     `outputs[].fields.default`), every member outside the included relations stays as it is (selectable or not), and
     only the relation's items are projected.
4. **Projected schema (`spec/annex-fields.md` F5).** With no top-level selection, the output schema is unchanged except
   at the occurrences of the projected relation's item `$ref`. At each occurrence of the relation's item `$ref` in the
   output schema, when the relation has an effective selection, the projected schema for that relation member is the
   target collection's item schema projected by the relation's effective selection under F4 and F5 (reducing `required`
   in every object cut node at or below the related item to the members present). This projection is applied per
   occurrence of the relation, so the target item schema referenced elsewhere is unaffected. When the relation has no
   effective selection, the unprojected target item schema applies.
5. **Cut nodes.** For an output whose collection declares `query.relations`, the output's declared paths include, for
   each relation, the target collection's selectable paths under `<relation>[]` (or `<relation>`), making the relation
   member and the target item schema cut nodes of the output (`spec/annex-fields.md` F5).
6. **`meta.fields` and how a caller reads it (`spec/annex-fields.md` F4 rule 5).** `meta.fields` lists the paths that
   were kept by whichever projections ran, ordered within each scope as `spec/annex-fields.md` F4 rule 5 defines:
   - When both the top level and a relation are projected, `meta.fields` lists the top-level kept paths (ordered by F4
     rule 5 against the output's `keep` and `paths`), followed by each included relation's kept paths (in
     `query.relations` order, and within each relation ordered by F4 rule 5 against the target collection's `keep` and
     `paths`; or the relation's path alone for an included relation without a selection), each path once.
   - When a relation has an effective selection and there is no top-level selection, `meta.fields` lists only the
     projected relation's kept paths under the relation's path (`owners[].id`, `owners[].name`), and nothing for the
     top level.
   - Whether the top level was projected is **not** read from `meta.fields`: it follows from the request (`fields`
     given) and the catalog (`outputs[].fields.default` declared). A path under a relation's path scopes that relation,
     and `meta.fields` alone does not say which projections ran. A caller that validates `data` builds the projected
     schema from its own `fields` and the catalog's `default` together with the effective relation selections, never
     from the shape of `meta.fields`.
7. **Relation `where` and `limit`.** `include.<relation>.where` and `include.<relation>.limit` are allowed only when the
   relation is declared with `many: true` (and `where` only when the target collection declares `query`). Passing
   `where` or `limit` on a relation where `many` is `false` (or `where` when the target collection has no `query`) is
   refused with `INPUT_INVALID`, reason `INVALID_VALUE`, `field` `"/include/<relation>/where"` or
   `"/include/<relation>/limit"`, `expected` `["fields"]`. There is no pagination cursor inside an included relation.
8. **Undeclared relations, rights and depth.** A key in `include` that is not in `query.relations` is refused with
   `INPUT_INVALID`, reason `RELATION_NOT_ALLOWED`, `field` `"/include/<key>"`, `expected` listing the declared relation
   names. Caller authorisation filters apply to included items just as to top-level items (Q2 rule 9). `include` is one
   level deep: a related item's options object takes only `fields`, `where` and `limit`, never a nested `include`.

## Q6. Layered `Where` and `Include` schemas in `schemas`

1. To avoid exponential schema size and recursive `$ref`s, an operation that accepts `where` publishes its `where`
   schema in the `schemas` answer (`spec/core.md` 12.6) as layered definitions in the `schemas` map, using only
   `#/schemas/<Name>` references:
   - `WhereField<k>` (for each field at zero-based index `k` in `query.fields`): let $V$ be the field's value schema,
     built from its `valueType`, `possibleValues` and `domain` exactly as `spec/core.md` 4.2.2 builds an argument's
     value schema. The condition object schema for the field is a closed object schema (`type: "object"`,
     `minProperties: 1`, `additionalProperties: false`) with one property per declared operator in the field's
     `operators`, derived from Q1 rule 3:
     - `$eq`, `$ne`, `$lt`, `$lte`, `$gt`, `$gte`: $V$.
     - `$in`, `$nin`: `{type: "array", items: V, minItems: 1, maxItems: limits.listItems, uniqueItems: true}`.
     - `$exists`: `{type: "boolean"}`.
     - `$contains`: `{type: "string", minLength: 1}` on a non-repeatable `string` field; $V$ (the element's schema) on
       a `repeatable: true` field.
     - `$startsWith`: `{type: "string", minLength: 1}`.
     When `$eq` is among the field's `operators`, `WhereField<k>` is `{"anyOf": [V, <condition object schema>]}` (where
     the bare scalar branch is $V$); when `$eq` is not among `operators`, `WhereField<k>` is the closed condition object
     schema alone, with no `anyOf`.
   - `Where0`: a closed object schema (`type: "object"`, `additionalProperties: false`, and `minProperties: 1` whenever
     `limits.depth > 0`) with one property per field in `query.fields` referencing `#/schemas/WhereField<k>`, and no
     logical operators.
   - `Where<d>` (for each integer level `d` from `1` to `limits.depth`): a closed object schema (`type: "object"`,
     `additionalProperties: false`) with the field properties of `Where0` plus `"$and"`, `"$or"` (`type: "array"`,
     `minItems: 1`, `maxItems: limits.listItems`, `items: {"$ref": "#/schemas/Where<d-1>"}`) and `"$not"`
     (`{"$ref": "#/schemas/Where<d-1>"}`). Every level below the root (`Where<d>` for `d` from `0` to
     `limits.depth - 1`) carries `minProperties: 1` so that an empty nested `where` object is refused (Q2 rule 5);
     `Where<limits.depth>`, which `Where` references and only the root uses, does not carry `minProperties: 1` (Q2
     rule 4).
   - `Where`: `{"$ref": "#/schemas/Where<limits.depth>"}`.
2. In the operation's derived `Input` schema (`spec/core.md` 4.2.2), the `where` property is
   `{"$ref": "#/schemas/Where"}` and the `include` property is `{"$ref": "#/schemas/Include"}`, with no `description` or
   other sibling of `$ref`.
3. An operation that accepts `include` publishes `Include` in `schemas` the same way: a closed object schema
   (`type: "object"`, `additionalProperties: false`) with one property per relation at zero-based index `m` in
   `query.relations`. For relation `m`, the property schema is a closed object (`type: "object"`,
   `additionalProperties: false`) with no `required` (so `include: {"owners": {}}` is valid and includes the relation
   with its defaults) and these properties:
   - `fields`: the schema the reserved argument `fields` has in `Input` (`{type: "array", items: {type: "string"}}`,
     `spec/core.md` 4.2.2, 4.3.1). The selectable paths of the relation are enforced by the tool (Q5 rule 2) and are
     not published in the schema.
   - `where`: `{"$ref": "#/schemas/WhereRelation<m>Level<target.limits.depth>"}`, present only when relation `m` has
     `many: true` and its target collection declares `query`. When present, the target collection's field conditions and
     levels are published in `schemas` under the reserved names `WhereRelation<m>Field<k>` (for target field index `k`)
     and `WhereRelation<m>Level<d>` (for `d` from `0` to the target collection's `limits.depth`), built by rule 1 above
     (with `minProperties: 1` on `WhereRelation<m>Level<d>` for `d` from `0` to `target.limits.depth - 1`, and omitted
     on `WhereRelation<m>Level<target.limits.depth>`).
   - `limit`: `{type: "integer", minimum: 1, maximum: <the relation's maxLimit>}`, present only when relation `m` has
     `many: true`.
4. All schema names matching `Where`, `Where<d>`, `WhereField<k>`, `Include`, `WhereRelation<m>Level<d>` and
   `WhereRelation<m>Field<k>` are reserved in `schemas` for this derivation. Because fields and relations are indexed by
   their zero-based position rather than their path spelling, no two names can collide.
