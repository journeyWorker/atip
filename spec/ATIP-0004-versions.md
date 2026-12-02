---
id: ATIP-0004
title: Versions
status: draft
requirement: mandatory
binds: [tool, caller]
wire: atip/2
depends: [ATIP-0001@1.0]
registers: [unknown-values]
x-level: L0
revisions:
  - {rev: "1.0", date: "2026-12-03", class: major, author: atip-COL, reviewer: Spec2Review, summary: "first numbered draft: versions, moved from the core without a change of rule"}
  - {rev: "2.0", date: "2026-12-03", class: major, author: atip-COL, reviewer: Spec2Review, decision: decisions/D60-minor-is-a-list-of-revisions.md, summary: "a minor of atip/2 is a fixed list of specification revisions, kept in a table of its own"}
---

# ATIP-0004: Versions

This specification defines what the contract id, the declared minor, `toolVersion`, `surface` and `schemaVersion` mean in the `atip/2` contract, what a tool may emit beyond its minor, and how the published schemas are identified.

The key words MUST, MUST NOT, REQUIRED, SHOULD, SHOULD NOT, RECOMMENDED, MAY and OPTIONAL are to be read as in BCP 14 (RFC 2119, RFC 8174) when, and only when, they appear in all capitals.

## 1. Normative sources

1.1. **Normative sources.** The JSON Schemas in `schema/` are normative for wire shapes, and the specifications of `atip/2` do not
restate every keyword they contain; the annexes (`spec/annex-fields.md`, `spec/annex-domains.md`,
`spec/annex-design.md`, `spec/annex-query.md`) and the binding documents are normative where a specification of `atip/2` refers to
them. Where prose and a schema disagree, the schema wins for shape and the prose for behaviour.

## 2. Versions

2.1. **Classes of change.** `atip/2` names the major contract; specification versions are `MAJOR.MINOR.PATCH`. A minor of
`atip/2` (`2.0`, `2.1`) is a fixed list of specification revisions, each written `<ID>@<revision>` as `ATIP-0000` 3.2
writes a dependency and listed in section 5; a tool declares the minor (2.4), never the list.

- A **PATCH** changes no rule.
- A **MINOR** (`2.1`, `2.2`) only adds OPTIONAL members, reserved arguments, kinds, conditions or listed string values,
  SHOULD or MAY rules, and MUST rules that bind only documents declaring that minor.
- A **MAJOR** (`atip/3`) removes or renames a member, reserved argument, core code or kind, changes an existing
  meaning, changes an HTTP method or status mapping, or adds a MUST rule that an existing conforming tool can fail.

The list of a minor differs from the list of the minor before it only by revisions whose changes are those the **MINOR**
bullet allows; a change the **MAJOR** bullet names cannot enter any minor of `atip/2`.

2.2. **`toolVersion`, `surface` and `schemaVersion`.** `meta.toolVersion` is informational and implies nothing about
contract compatibility. `tree.surface` (`"v1"`, `spec/core.md` 12.3) is the tool's surface version segment on HTTP; a change of
operation meaning in a tool is a new operation name and a clean cutover (2.3). Every operation output has its own
`schemaVersion` `<major>.<minor>`: adding an optional output member bumps the minor, removing or changing a member bumps
the major. A caller accepts unknown members within a major `schemaVersion` it knows and refuses an unknown major.

2.3. **Clean cutovers.** Removing or renaming a collection, operation, argument, error code, warning code or reason in
a tool is a breaking change to that tool's surface: the old name is not kept as an alias (4.1). A name is never reused with another meaning.

2.4. **Declaring the minor.** `meta.contract` is `"atip/2"` and `meta.contractVersion` is the minor the tool implements
(`"2.0"`), required on every envelope and stream `start` item. One build of a tool declares one contract and one minor
across every binding it serves, and emits nothing defined only in a later minor.

2.5. **Published schemas.** The normative JSON Schemas for `atip/2` use JSON Schema draft 2020-12 with `$id` URLs under
`https://atip.chorok.dev/2/` (`schema/<name>.schema.json`). They are closed (`additionalProperties: false`) for checking
tools; a caller that validates responses at run time reads them open (`additionalProperties: false` dropped and unknown
listed strings handled as ATIP-0005 1.1 says).

2.5.1. An `$id` is an identifier, not a location: nothing is served at the URL, and a client MUST NOT need to
dereference one. A `$ref` to a published `$id` (`https://atip.chorok.dev/2/catalog.schema.json#/$defs/data`) names that
schema; a client resolves it from the copy of `schema/` that ships with its implementation of this contract version. A
schema a tool references by any other `$id` is embedded in the `schemas` answer that references it (`spec/core.md` 12.6).

## 3. Extension members

3.1. **Extension members (`x-`).** Members matching `^x-[a-z][a-z0-9-]*$` MAY appear in
`meta`, `error`, error details, steps, registry entries, catalog documents and guide documents. Any such name is allowed
(`x-request-id`); `x-<tool>`, named after the tool, is the recommended name for data that belongs to that tool alone. A
tool MUST NOT emit any other member not defined by its declared minor, and callers ignore unknown members (ATIP-0005 1.1).

## 4. Clean cutovers

4.1. **Clean cutovers.** A renamed or removed collection, operation or argument is not kept as an alias; a removed
spelling MAY be recognised only to refuse it (`OPERATION_NOT_FOUND` or `INPUT_INVALID`) with the replacement as
`hint`.

## 5. The minors of `atip/2`

5.1. **Lists.** The table of a minor lists the specifications of `atip/2` that the minor contains, each at the revision
the minor fixes (2.1). `ATIP-0000` is not in a list: its `wire` is `none`, so it is the grammar of the specifications and
no part of the contract.

5.2. **Open and closed.** The list of `2.0` is open while the specifications of `atip/2` are being numbered, and closes
when the last of them is numbered. An open list binds no one: it is not fixed, and no conformance claim may cite a
`draft` (`ATIP-0000` 4.1).

5.3. **The minor `2.0`.**

<!-- minor 2.0 of atip/2, open. Generated by scripts/specs.ts from the headers of the specifications of atip/2. Nobody edits it by hand: run `bun run scripts/specs.ts --write`. -->

| Specification | Revision | Title |
| --- | --- | --- |
| `ATIP-0001` | 1.0 | Response envelope |
| `ATIP-0002` | 1.0 | Errors |
| `ATIP-0003` | 1.0 | Warnings |
| `ATIP-0004` | 2.0 | Versions |
| `ATIP-0005` | 1.0 | Caller tolerance |
| `ATIP-0006` | 1.0 | Redaction |
| `ATIP-0007` | 1.0 | Caller identity |
| `ATIP-0008` | 1.0 | Effects |
| `ATIP-0009` | 1.0 | Conformance |

<!-- end minor 2.0 -->
