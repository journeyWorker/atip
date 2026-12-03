# D63. A conformance level is stated per sentence: the header names the level of the body, a sentence of another level says "At Lx"

Date: 2026-12-03 · Version: 2.0 (draft) · Where: `spec/` as a whole, the `x-level` of each numbered specification, `spec/ATIP-0009-conformance.md`, `crates/atip-check/src/checks/mod.rs`; amends [D58](D58-spec-split.md) choice (b)

The owner was asked (decision queue ticket 99, 2026-12-03):

> conformance level(L0/L1/L2)을 문서 단위로 매기겠소, 요건(문장) 단위로 매기겠소? 그리고 본문과 검사기의 level이 다를 때 무엇을 기준으로 맞추겠소?

and chose the option:

> 문장 단위: 헤더는 문서 본체의 level, 다른 level의 문장은 'At Lx'로 명시. 본문이 기준이고 검사기가 따름

He added no words. The two options he did not choose were to give a level to a document and move the sentences of another
level to a document of that level, and to take the checker as the reference, leaving the level of each rule as it is and
fitting the text to it.

The option's tradeoff as put to him (a translation from the Korean; the Korean is the record): the text already writes it
this way in 13 places and the checker judges it that way; the 55 boundaries do not change. The content of each level
follows the design table of D49 (L0: envelope, error, framing failure; L1: operation, schema; L2: additional features),
which the editor applies by revisions, in 19 groups, and reports. Its drawback is that the level of a document does not
come down to one.

What it settles:

- A conformance level is a property of a requirement, which is a sentence, and not of a document. The `x-level` of a
  specification is the level of the body of the document. A sentence of the document that is of another level says so
  with "At Lx".
- Where the text and the checker differ in the level of a requirement, the text is the reference and the checker follows
  it. The checker is evidence of conformance and does not define it.
- It amends choice (b) of [D58](D58-spec-split.md), which put one level in the header of each specification: the header
  names the level of the body, and the levels of the sentences that differ are stated in them.

What it does not settle, and what this record does not do: no specification and no rule of the checker is changed by it.
The application follows in later revisions by the editor, each reported: the rules that move from one level to another,
the table of levels of `spec/core.md` 3.2 generated from the headers, and the nineteen groups of requirements whose level
differs between the text and the checker.
