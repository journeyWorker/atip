---
id: ATIP-0007
title: Caller identity
status: draft
requirement: mandatory
binds: [tool]
wire: atip/2
depends: [ATIP-0002@1.0]
registers: [core-codes, reasons]
x-level: L0
revisions:
  - {rev: "1.0", date: "2026-12-03", class: major, author: atip-COL, reviewer: Spec2Review, summary: "first numbered draft: how a credential becomes a caller, moved from the core without a change of rule"}
---

# ATIP-0007: Caller identity

This specification defines how a credential becomes a caller in the `atip/2` contract, when a request without one is refused, and what a tool scopes to the caller.

The key words MUST, MUST NOT, REQUIRED, SHOULD, SHOULD NOT, RECOMMENDED, MAY and OPTIONAL are to be read as in BCP 14 (RFC 2119, RFC 8174) when, and only when, they appear in all capitals.

## 1. Credentials

1.1. **Credentials.** Credentials never travel as operation arguments on HTTP or MCP; they arrive through the
transport's authentication mechanism, and a missing, invalid or expired credential is refused with
`AUTHENTICATION_REQUIRED` (ATIP-0002 4).

## 2. Caller scoping

2.1. **Caller scoping.** On any multi-caller deployment, paging cursors (`spec/core.md` 8.1.2), query results and included relations
(`spec/annex-query.md` Q2, Q5), idempotency keys (`spec/core.md` 7.4) and work identifiers (`spec/core.md` 9.3) MUST be scoped to the authenticated
caller so that one caller cannot read, widen, replay or monitor another caller's data or work.
