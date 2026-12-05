# D66. A CLI batch element that is not an object is named: `field` is `"/<index>"`

Date: 2026-12-05 · Version: 2.0 (draft) · Where: `spec/ATIP-0002-errors.md` (4.3, `NOT_OBJECT`), `spec/ATIP-0047-cli-batches.md` (1),
`crates/atip` (`error.field-frame`), `crates/atip-check/src/checks/cli.rs` (`L2.batch`), `packages/atip/src/cli.ts`, and
`scripts/check.ts`; answers issue #91

The owner was asked (decision queue ticket 210, 2026-12-05):

> CLI 배치 문서의 원소 하나가 객체가 아닐 때, 오류의 field를 그 원소(/<index>)로 하겠소?

and chose the option:

> 원소를 가리킨다: field는 "/<index>"

He added no words. The option he did not choose was to leave it as it was: the whole document is refused and `field` is `""`.

The case, as issue #91 put it: a CLI batch document is an array (or NDJSON); when one element is not an object
(`[{…}, 3]`), the document was refused with `NOT_OBJECT` and `field` `""`, so the caller was not told which element.
`BATCH_INCOMPLETE` already names `"/<index>"` and a failure of a member of an element names `"/<index>/…"`; the Rust
runtime and the checker's rule `error.field-frame` disagreed about it.

What it settles:

- A batch (a JSON array, or an NDJSON stream of more than one JSON value) one of whose elements is not a JSON object is
  refused with `INPUT_INVALID`, reason `NOT_OBJECT`, `field` `"/<index>"` of the first such element, before any element
  is preflighted.
- A document that is neither an object nor an array keeps `field` `""`; so does a framing failure elsewhere.
- On MCP the `arguments` member that is not an object is still `"/arguments"`.

It is applied as a revision of `ATIP-0002` (2.0) and `ATIP-0047` (3.0): it changes the value an existing tool emits, so both
are `major` (`ATIP-0000` 6.2). The checker follows the text: `error.field-frame` accepts `"/<index>"` for `NOT_OBJECT` when
the request holds a batch with a non-object element, and refuses `""` there; `L2.batch` probes a batch with a non-object
element. The Rust crate already answered `"/<index>"`; the TypeScript package answered `NOT_JSON` at `""` for an NDJSON
stream with a non-object value, and now answers as the Rust crate does.
