# D61. The packages are released while the specifications are `draft`; minor `2.0` closes at `candidate`

Date: 2026-12-03 · Version: 2.0 (draft) · Where: `CHANGELOG.md`, `README.md`, `spec/ATIP-0004-versions.md` section 5

The owner was asked (decision queue ticket 92, 2026-12-03):

> 패키지를 릴리스할 때 번호 문서들이 어떤 상태여야 하고, minor 2.0의 목록은 언제 닫겠소?

and chose the option:

> 분리 뒤 draft 상태로 0.x 릴리스, 2.0은 candidate가 될 때 닫음

He added no words. The two options he did not choose were to raise the specifications to `candidate` and close `2.0`
before the release, and to raise them to `stable` before the release.

What it settles:

- The crate `atip` 0.4.0, the checker `atip-check` 0.5.0 and the TypeScript package `@journeykit/atip` 0.3.0 are
  released once `spec/` is divided into the numbered specifications ([D58](D58-spec-split.md)), with every
  specification of `atip/2` in the status `draft`. The packages stay below 1.0.
- The minor `2.0` of `atip/2` stays open at that release. Its list of specification revisions
  ([D60](D60-minor-is-a-list-of-revisions.md)) is the generated `spec/MINORS.md`, which follows the headers; a tool
  that declares `2.0` declares an open minor, whose list may still change.
- The minor `2.0` closes when its specifications are `candidate`: the revision of `ATIP-0004` that writes the list in
  its section 5 is made then, not before.

What it does not settle: what a specification must show to become `candidate` beyond ATIP-0000 7 and the parameters of
`spec/PARAMETERS.md`. The patch number and the string `2.0.0-draft` are settled by [D62](D62-no-patch-number.md).
