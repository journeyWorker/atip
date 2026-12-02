---
id: ATIP-0042
title: Dry run
status: draft
requirement: optional
binds: [tool]
wire: atip/2
depends: [ATIP-0037@1.0, ATIP-0041@1.0]
registers: [reserved-arguments]
x-level: L2
revisions:
  - {rev: "1.0", date: "2026-12-03", class: major, author: atip-COL, reviewer: Spec2Review, summary: "first numbered draft: how a write operation runs every check and changes nothing: `dryRun`, moved from the core without a change of rule"}
---

# ATIP-0042: Dry run

This specification defines, in the `atip/2` contract, how a write operation runs every check and changes nothing.

The key words MUST, MUST NOT, REQUIRED, SHOULD, SHOULD NOT, RECOMMENDED, MAY and OPTIONAL are to be read as in BCP 14 (RFC 2119, RFC 8174) when, and only when, they appear in all capitals.

## 1. Dry run (`dryRun`)

A `write` operation whose HTTP method carries a request body (`POST` or `PATCH`: `create`, `update`, a `write` action,
or a `write` root operation, never `delete`) MAY declare the reserved argument `dryRun` (ATIP-0019 4.1). `delete` never declares
`dryRun` because a `destructive` operation already previews without `commit` (ATIP-0041 1.1) and an HTTP `DELETE` request has no
body to carry `dryRun` (ATIP-0037 3.3). When `dryRun: true` is given, the operation runs every stateless
check and stateful precondition the real execution would, refuses with the same error codes where it would refuse,
changes nothing (ATIP-0008 2), and returns a report of what would change.
