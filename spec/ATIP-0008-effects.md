---
id: ATIP-0008
title: Effects
status: draft
requirement: mandatory
binds: [tool]
wire: atip/2
depends: [ATIP-0002@1.0]
registers: [catalog-rules, unknown-values]
x-level: L2
revisions:
  - {rev: "1.0", date: "2026-12-03", class: major, author: atip-COL, reviewer: Spec2Review, summary: "first numbered draft: effects and idempotency classes, moved from the core without a change of rule"}
---

# ATIP-0008: Effects

This specification defines what an effect is in the `atip/2` contract: the three effect classes, the idempotency classes, and the answers that make no effect.

The key words MUST, MUST NOT, REQUIRED, SHOULD, SHOULD NOT, RECOMMENDED, MAY and OPTIONAL are to be read as in BCP 14 (RFC 2119, RFC 8174) when, and only when, they appear in all capitals.

## 1. Effects

1.1. Every operation declares an **effect**:

- `read`: makes no change to state the tool or its user owns (beyond any incidental effect declared in `effectNote`).
- `write`: creates or updates state.
- `destructive`: deletes or overwrites data others depend on, or makes a change that is costly or impossible to undo.

## 2. Operations that make no effect

2.1. A refusal (`error.refused: true`), a destructive preview (`spec/core.md` 7.5.1), a call with `dryRun: true` (`spec/core.md` 7.6), `schema` (`spec/core.md` 12),
`skills.list` and `skills.get` (`spec/core.md` 12.8), and CLI `--help` or `--version` MUST NOT make any effect (no file, record, cache,
audit log, telemetry or remote state change), whatever `effectNote` says. Emitting the response on the transport is not
an effect.

## 3. Idempotency classes

3.1. Every `write` and `destructive` operation declares `idempotency`, describing the effect of repeating the same request
with the same arguments:

- `replay-safe`: repeating makes no further effect and returns the same result (or an unchanged status).
- `content-keyed`: repeating with the same content is a no-op; repeating with different content under the same key is
  refused.
- `appends`: repeating creates another record or effect each time (a `delete` operation is never `appends`).
- `once`: repeating after success is refused with nothing changed.

3.2. `read` operations are inherently replay-safe and omit `idempotency`.

## 4. Effect and `idempotency` in the catalog

6. **Effect, `idempotency` and `async`.** `idempotency` is present exactly for `write` and `destructive` operations (and
   for `delete` is never `"appends"`); `async` is present only on an operation whose `async.monitor` names a `read`
   operation in the same catalog, one that requires no argument other than `id` (`spec/core.md` 9.1).
