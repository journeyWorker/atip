---
id: ATIP-0001
title: Response envelope
status: draft
requirement: mandatory
binds: [tool, caller]
wire: atip/2
depends: []
registers: [meta-members]
x-level: L0
revisions:
  - {rev: "1.0", date: "2026-12-03", class: major, author: atip-COL, reviewer: Spec2Review, summary: "first numbered draft: response envelope, moved from the core without a change of rule"}
---

# ATIP-0001: Response envelope

This specification defines the response envelope of the `atip/2` contract: the one JSON document a tool answers with, `{ok, data | error, meta}`, its encoding, and the members every `meta` carries.

The key words MUST, MUST NOT, REQUIRED, SHOULD, SHOULD NOT, RECOMMENDED, MAY and OPTIONAL are to be read as in BCP 14 (RFC 2119, RFC 8174) when, and only when, they appear in all capitals.

## 1. The envelope

Shape: `schema/envelope.schema.json`. Every JSON document emitted by a tool MUST be compact (no space, tab, CR or LF
outside JSON strings) and encoded in UTF-8.

1.1. A successful response is `{ok: true, data, meta}`. A failed response is `{ok: false, error, meta}` (on HTTP,
wrapped in an RFC 9457 problem details object whose extension members are the failure envelope's members,
`spec/binding-http.md` 3.1.2).

1.2. `ok` is `true` on success and `false` on failure. Each binding maps `ok`, `error.refused`, the error code's
condition and `verdict` to its transport outcome signal (`spec/binding-cli.md` 6, `spec/binding-http.md` 4,
`spec/binding-mcp.md` 4).

1.3. Object keys in protocol documents are camelCase, except inside a stored user record embedded verbatim in `data`,
as its output schema declares.

1.4. Absent optional members of the envelope, `meta`, `error`, steps and catalog documents are omitted, never `null`.

1.5. **`meta`** carries only these members and tool extension members matching `^x-[a-z][a-z0-9-]*$` (ATIP-0004 3.1):

| Member | Present | Meaning |
|---|---|---|
| `contract`, `contractVersion` | Always | `"atip/2"` and the declared minor (`"2.0"`, ATIP-0004 2.4) |
| `schemaVersion` | Always | Version `<major>.<minor>` of the output schema `data` follows (1.7); on a `schema` answer, the declared minor |
| `tool`, `toolVersion` | Always | The tool name (`^[a-z][a-z0-9]*(-[a-z0-9]+)*$`) and its release string |
| `operation` | On every answer, success or failure, once the operation resolved: on a failure after the operation is known (`INPUT_TOO_LARGE`, a body that is not JSON or not an object, every input error, `INTERNAL`) as on a success. On `OPERATION_REQUIRED` always the collection name the request named, because the request resolved to that collection; omitted only when it named none (the bare root). Omitted on a failure before the operation resolved: a framing failure of the binding, `OPERATION_NOT_FOUND`, and every `AUTHENTICATION_REQUIRED`, which tells a caller without a credential nothing about the route | The operation id (`members.get`), or the collection name of an `OPERATION_REQUIRED`. `OPERATION_NOT_FOUND` carries `schema` only on the `schema` operation's own refusal of an unknown `operation` or `collection` argument |
| `output` | With `data`, when the operation declares more than one output | Which output schema in `schemas` `data` follows |
| `work` | On an accepted async answer and every non-refusal answer of a monitor operation (`refused: true` never carries `work`) | `{id, state, createdAt, updatedAt}` of the asynchronous work (`spec/core.md` 9.1) |
| `context` | OPTIONAL | Resolved context arguments the operation used (1.6) |
| `next` | OPTIONAL | Runnable follow-up steps (`schema/step.schema.json`), best first (`spec/core.md` 11.1) |
| `warnings` | OPTIONAL | Non-fatal warning objects `{code, message, field?}` (ATIP-0003 1) |
| `coverage` | OPTIONAL | What a check or listing examined (ATIP-0002 3.3) |
| `page` | On a paged answer | `{returned, nextCursor?, total?}` (`spec/core.md` 8.1) |
| `truncated` | On an answer cut by size | `{path, kept, total?, bytes?, maxBytes?}` (`spec/core.md` 8.1.3) |
| `fields` | On a field-projected answer | The kept field paths, including `keep` and `include` paths (`spec/core.md` 8.2) |

1.6. **Context.** `meta.context` holds, under each context argument's camelCase name, the value the operation used
(explicitly given or resolved from the environment or workspace), so a caller can repeat the request in the same
context.

1.7. **Version of `data`.** `meta.schemaVersion` is the version of the output schema `data` follows; on a failure
without `data`, the version of the output the request would have produced (on the CLI, the batch output for a batch,
else the first non-batch output); `"1.0"` before an operation resolves.
