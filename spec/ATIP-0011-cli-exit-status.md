---
id: ATIP-0011
title: CLI exit status
status: draft
requirement: mandatory
binds: [tool]
wire: atip/2
depends: [ATIP-0002@1.0]
x-level: L0
revisions:
  - {rev: "1.0", date: "2026-12-03", class: major, author: atip-COL, reviewer: Spec2Review, summary: "first numbered draft: how `ok` and `error.refused` map to the exit status, moved from the CLI binding without a change of rule"}
---

# ATIP-0011: CLI exit status

This specification defines, in the `atip/2` contract, how `ok` and `error.refused` map to the exit status 0, 1 or 2 of a command line.

The key words MUST, MUST NOT, REQUIRED, SHOULD, SHOULD NOT, RECOMMENDED, MAY and OPTIONAL are to be read as in BCP 14 (RFC 2119, RFC 8174) when, and only when, they appear in all capitals.

## 1. Outcome and exit status

1.1. **The exit status rule (Table T3).** `ok` is `true` if and only if the process exit status is `0`:

| Outcome / condition | `ok` | `error.refused` | CLI exit status | Meaning |
|---|---|---|---|---|
| Success (including preview, dry run, accepted work, and monitor without `--wait` in any state) | `true` | — | `0` | The operation did what was asked |
| Non-refusal failure: `FAILED`, `INCOMPLETE`, `TIMEOUT`, `INTERNAL`, `UNVERIFIABLE`, `BATCH_INCOMPLETE` | `false` | `false` | `1` | The operation ran, and its answer is negative, incomplete or timed out |
| Refusal: `INVALID`, `REQUIRED`, `NOT_FOUND`, `EXISTS`, `CONFLICT`, `STALE`, `EXPIRED`, `DENIED`, `UNSUPPORTED`, `TOO_LARGE`, `LIMITED`, `CORRUPT`, `UNAVAILABLE` (including all other core codes) | `false` | `true` | `2` | The operation refused to run before starting work; nothing changed |

No other exit status is emitted by the tool's own code (except for a passthrough command that declares its exit behaviour
in `effectNote`, ATIP-0009 1.4).

1.2. **Signals.** A process terminated by an unhandled signal ends without printing an envelope, reported by the
operating system as a signal wait status or as exit `128 + n` by a shell launcher. A tool SHOULD release locks or
temporary resources it claimed and retain default `SIGPIPE` behaviour.
