# D48. Decisions are kept in decisions/, never in the spec or its annexes

Date: 2026-11-30 · Version: 1.6.2 · Where: spec, annexes

> spec 문서도 밑에 디시전이니 그딴거 담지말고 그런걸 분리해서 관리하라고. rfc 문서에 왜 내가 내린 결정내용이 달려있냐.

The spec and its annexes carry no decision: no appendix of decisions, no citation of one, no history of the reviews that adopted a version. Decisions are kept one record per file in `decisions/`, with an index in `decisions/README.md`; their ids never change. Documents that are not normative (`approaches/`, `CHANGELOG.md`, `examples/README.md`, tests and script comments) may cite a decision, as a link to `decisions/D<n>`. The spec's former Appendix A moved there as it was (D1 to D44); Appendix B (Prior art) became Appendix A. This is a patch (spec 15.1): no rule changes.
