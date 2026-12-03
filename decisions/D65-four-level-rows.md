# D65. Four levels the design table did not settle: effects at L0, MCP discovery from L1, the registry URL a MUST from L1, paging mandatory

Date: 2026-12-03 · Version: 2.0 (draft) · Where: `spec/ATIP-0008-effects.md` (its `x-level`), `spec/ATIP-0012`, the MCP
binding's discovery specifications, the HTTP problem `type` specifications, `spec/ATIP-0028-paging.md`, and
`crates/atip-check/src/checks/`; applies [D63](D63-level-is-per-sentence.md) and adds four rows to the levels table of
[D49](D49-atip-2-design.md)

The owner was asked (decision queue ticket 138, 2026-12-03):

> #99(level은 문장 단위, 본문이 기준)를 적용하는데 D49의 설계 표가 답하지 않는 곳이 넷 있소. 편집자의 제안 넷을 그대로 적용하겠소, 아니면 일부를 달리 정하겠소?

and chose the option:

> 제안 넷을 그대로 적용: effects L0, MCP umbrella는 L1부터, registry URL은 L1부터 MUST, paging 필수

He added no words. The options he did not choose were to apply three of the proposals and leave paging optional, as the
checker treats it today, and to put each of the four to him separately.

The four proposals as put to him (a translation from the Korean; the Korean is the record):

1. **Effects.** `ATIP-0008` is marked L2 in its header and L0 in the list he approved; the design table does not list it.
   L1 specifications depend on it and an L0 rule (a refusal makes no effect) cites it. Proposal: L0.
2. **What an MCP server answers at L0.** `ATIP-0012` 2.3, an L0 text, says that at L0 the server answers `tools/list`,
   `tools/call` and `server/discover`, which L1 specifications define; the design table gives L0 MCP only the mapping of
   results and framing failures. Proposal: the umbrella tool per effect, the derived `tools/list` and the instructions
   of `server/discover` from L1; at L0 the server keeps only the shape of the tool results it gives.
3. **The registry entry URL on HTTP** (the problem `type` of an error code). The L0 text says MUST, the L1 text says
   SHOULD at L0. Proposal: MUST from L1, SHOULD at L0 (RFC 9457 does not require that `type` be dereferenceable).
4. **Paging.** The design table says "where offered"; `ATIP-0028` says every list takes `limit` and `cursor`; the
   checker passes a list without `cursor`. Proposal: mandatory, so that every list takes the same control arguments and
   an agent can predict them. Cost: an L1 tool with a list without a cursor has to change it.

What it settles:

- `ATIP-0008` is an L0 specification.
- An MCP server conforming at L0 maps its results and framing failures; the umbrella tools, the derived `tools/list` and
  the instructions of `server/discover` are L1.
- An HTTP server serves the registry entry URL of each error code it answers with at L1 and above; at L0 it SHOULD.
- Every `list` operation takes `limit` and `cursor` (`ATIP-0028` 1.1); the checker refuses a list without `cursor`.

These are applied as revisions of the named specifications under D63: a sentence of a level other than its
specification's says "At Lx". The checker follows the text (D63), so its rule ids change once, in `atip-check` 0.6.0.
