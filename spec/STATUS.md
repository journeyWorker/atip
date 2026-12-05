# ATIP status

**0 of 55** specifications in minor `2.0` are `candidate`; the minor closes when all are ([D61](../decisions/D61-release-as-draft.md)).

Last verification, the checker's own run against atip (`atip check --bin atip --fixture crates/atip-check/tests/self/atip.fixture.json --level L2 --deep` by atip-check 0.7.0, cli binding, contract 2.0): **55 of 67** checks passed, **0** failed, **0** unprovided, **12** do not apply or are entailed. It may be older than the head; see Reading.

Generated from `spec/status.json` by `bun scripts/status.ts --write`. Do not edit by hand. How to read the tables is at the end.

## Layer summary

**State**: `돈다` = at least one check that cites the specification ran and passed, and none that cites it failed or is unprovided; `멈춤` = a check that cites it failed; `확인 안 됨` = no check of it ran (none cites it, or the checks that cite it do not apply to atip). **Checks** is `passed/cited`, with the checks that did not run after it.

| Layer | 돈다 | 멈춤 | 확인 안 됨 | draft | candidate | stable | deprecated | withdrawn | L0 | L1 | L2 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Core | 18/30 | 0/30 | 12/30 | 30/30 | 0/30 | 0/30 | 0/30 | 0/30 | 9/30 | 15/30 | 6/30 |
| CLI binding | 7/8 | 0/8 | 1/8 | 8/8 | 0/8 | 0/8 | 0/8 | 0/8 | 2/8 | 4/8 | 2/8 |
| HTTP binding | 1/10 | 0/10 | 9/10 | 10/10 | 0/10 | 0/10 | 0/10 | 0/10 | 5/10 | 2/10 | 3/10 |
| MCP binding | 1/7 | 0/7 | 6/7 | 7/7 | 0/7 | 0/7 | 0/7 | 0/7 | 2/7 | 2/7 | 3/7 |
| **Total** | 27/55 | 0/55 | 28/55 | 55/55 | 0/55 | 0/55 | 0/55 | 0/55 | 18/55 | 23/55 | 14/55 |

## Core

| Id | Title | State | Checks | Level | Status | Requirement | Revision |
| --- | --- | --- | --- | --- | --- | --- | --- |
| [ATIP-0001](ATIP-0001-envelope.md) | Response envelope | 돈다 | 9/9 | L0 | draft | mandatory | 2.0 |
| [ATIP-0002](ATIP-0002-errors.md) | Errors | 돈다 | 8/8 | L0 | draft | mandatory | 2.1 |
| [ATIP-0003](ATIP-0003-warnings.md) | Warnings | 돈다 | 1/1 | L0 | draft | optional | 1.0 |
| [ATIP-0004](ATIP-0004-versions.md) | Versions | 돈다 | 1/1 | L0 | draft | mandatory | 3.1 |
| [ATIP-0005](ATIP-0005-caller-tolerance.md) | Caller tolerance | 확인 안 됨 | not cited | L0 | draft | mandatory | 1.0 |
| [ATIP-0006](ATIP-0006-redaction.md) | Redaction | 확인 안 됨 | not cited | L0 | draft | mandatory | 1.0 |
| [ATIP-0007](ATIP-0007-caller-identity.md) | Caller identity | 확인 안 됨 | not cited | L0 | draft | mandatory | 1.0 |
| [ATIP-0008](ATIP-0008-effects.md) | Effects | 돈다 | 1/2, 1 not run | L0 | draft | mandatory | 2.0 |
| [ATIP-0009](ATIP-0009-conformance.md) | Conformance | 돈다 | 1/2, 1 not run | L0 | draft | mandatory | 2.0 |
| [ATIP-0018](ATIP-0018-operations.md) | Operations | 돈다 | 3/3 | L1 | draft | mandatory | 3.0 |
| [ATIP-0019](ATIP-0019-input-document.md) | Input document | 돈다 | 3/3 | L1 | draft | mandatory | 4.0 |
| [ATIP-0020](ATIP-0020-argument-domains.md) | Argument domains | 돈다 | 1/1 | L1 | draft | optional | 1.0 |
| [ATIP-0021](ATIP-0021-steps.md) | Steps | 돈다 | 2/2 | L1 | draft | mandatory | 1.0 |
| [ATIP-0022](ATIP-0022-catalog.md) | Catalog | 돈다 | 7/8, 1 not run | L1 | draft | mandatory | 1.0 |
| [ATIP-0023](ATIP-0023-argument-constraints.md) | Argument constraints | 돈다 | 2/3, 1 not run | L1 | draft | mandatory | 1.0 |
| [ATIP-0024](ATIP-0024-request-processing.md) | Request processing | 돈다 | 7/7 | L1 | draft | mandatory | 1.0 |
| [ATIP-0025](ATIP-0025-binding-projection.md) | Binding projection | 확인 안 됨 | not cited | L1 | draft | mandatory | 1.0 |
| [ATIP-0026](ATIP-0026-catalog-search.md) | Catalog search | 돈다 | 1/1 | L1 | draft | optional | 1.0 |
| [ATIP-0027](ATIP-0027-operation-design.md) | Operation design | 확인 안 됨 | not cited | L1 | draft | mandatory | 2.0 |
| [ATIP-0028](ATIP-0028-paging.md) | Paging | 돈다 | 1/1 | L1 | draft | mandatory | 2.1 |
| [ATIP-0029](ATIP-0029-field-paths.md) | Field paths | 돈다 | 1/1 | L1 | draft | optional | 1.0 |
| [ATIP-0030](ATIP-0030-field-selection.md) | Field selection | 돈다 | 1/1 | L1 | draft | optional | 1.0 |
| [ATIP-0031](ATIP-0031-query-profile.md) | Query profile | 확인 안 됨 | not cited | L1 | draft | optional | 1.0 |
| [ATIP-0032](ATIP-0032-included-relations.md) | Included relations | 확인 안 됨 | not cited | L1 | draft | optional | 1.0 |
| [ATIP-0041](ATIP-0041-preview-commit.md) | Preview and commit | 확인 안 됨 | 0/4, 4 not run | L2 | draft | mandatory | 3.0 |
| [ATIP-0042](ATIP-0042-dry-run.md) | Dry run | 확인 안 됨 | 0/1, 1 not run | L2 | draft | optional | 1.0 |
| [ATIP-0043](ATIP-0043-idempotency-keys.md) | Idempotency keys | 확인 안 됨 | 0/1, 1 not run | L2 | draft | optional | 1.0 |
| [ATIP-0044](ATIP-0044-accepted-work.md) | Accepted work | 확인 안 됨 | 0/1, 1 not run | L2 | draft | optional | 1.0 |
| [ATIP-0045](ATIP-0045-streams.md) | Streams | 확인 안 됨 | 0/1, 1 not run | L2 | draft | optional | 1.0 |
| [ATIP-0046](ATIP-0046-guides.md) | Guides | 돈다 | 2/2 | L2 | draft | mandatory | 1.0 |

## CLI binding

| Id | Title | State | Checks | Level | Status | Requirement | Revision |
| --- | --- | --- | --- | --- | --- | --- | --- |
| [ATIP-0010](ATIP-0010-cli-json-mode.md) | CLI JSON mode | 돈다 | 7/7 | L0 | draft | mandatory | 1.0 |
| [ATIP-0011](ATIP-0011-cli-exit-status.md) | CLI exit status | 돈다 | 1/1 | L0 | draft | mandatory | 1.0 |
| [ATIP-0033](ATIP-0033-cli-command-line.md) | CLI command line | 돈다 | 4/4 | L1 | draft | mandatory | 1.0 |
| [ATIP-0034](ATIP-0034-cli-input.md) | CLI input document | 돈다 | 4/4 | L1 | draft | mandatory | 1.0 |
| [ATIP-0035](ATIP-0035-cli-help.md) | CLI help and discovery | 돈다 | 7/7 | L1 | draft | mandatory | 2.0 |
| [ATIP-0036](ATIP-0036-cli-artifacts.md) | CLI artifacts | 돈다 | 1/1 | L1 | draft | optional | 1.0 |
| [ATIP-0047](ATIP-0047-cli-batches.md) | CLI batches | 돈다 | 2/3, 1 not run | L2 | draft | optional | 3.1 |
| [ATIP-0048](ATIP-0048-cli-streams.md) | CLI streams | 확인 안 됨 | 0/1, 1 not run | L2 | draft | optional | 1.0 |

## HTTP binding

| Id | Title | State | Checks | Level | Status | Requirement | Revision |
| --- | --- | --- | --- | --- | --- | --- | --- |
| [ATIP-0014](ATIP-0014-http-status.md) | HTTP status | 돈다 | 1/1 | L0 | draft | mandatory | 1.1 |
| [ATIP-0015](ATIP-0015-http-problem-details.md) | HTTP problem details | 확인 안 됨 | not cited | L0 | draft | mandatory | 2.0 |
| [ATIP-0016](ATIP-0016-http-caching.md) | HTTP caching | 확인 안 됨 | not cited | L0 | draft | mandatory | 1.0 |
| [ATIP-0017](ATIP-0017-http-authentication.md) | HTTP authentication | 확인 안 됨 | not cited | L0 | draft | optional | 1.0 |
| [ATIP-0037](ATIP-0037-http-request.md) | HTTP request | 확인 안 됨 | not cited | L1 | draft | mandatory | 3.0 |
| [ATIP-0038](ATIP-0038-http-request-order.md) | HTTP request order | 확인 안 됨 | not cited | L0 | draft | mandatory | 3.1 |
| [ATIP-0049](ATIP-0049-http-idempotency-key.md) | HTTP Idempotency-Key header | 확인 안 됨 | not cited | L2 | draft | optional | 1.0 |
| [ATIP-0050](ATIP-0050-http-streams.md) | HTTP streams | 확인 안 됨 | not cited | L2 | draft | optional | 1.0 |
| [ATIP-0051](ATIP-0051-http-accepted-work.md) | HTTP accepted work | 확인 안 됨 | not cited | L2 | draft | optional | 1.0 |
| [ATIP-0052](ATIP-0052-http-openapi.md) | Derived OpenAPI document | 확인 안 됨 | not cited | L1 | draft | mandatory | 2.1 |

## MCP binding

| Id | Title | State | Checks | Level | Status | Requirement | Revision |
| --- | --- | --- | --- | --- | --- | --- | --- |
| [ATIP-0012](ATIP-0012-mcp-revision.md) | MCP revision | 확인 안 됨 | not cited | L0 | draft | mandatory | 2.0 |
| [ATIP-0013](ATIP-0013-mcp-result.md) | MCP result | 돈다 | 1/1 | L0 | draft | mandatory | 2.0 |
| [ATIP-0039](ATIP-0039-mcp-call.md) | MCP call | 확인 안 됨 | not cited | L1 | draft | mandatory | 1.0 |
| [ATIP-0040](ATIP-0040-mcp-tools.md) | MCP tools | 확인 안 됨 | not cited | L1 | draft | mandatory | 1.0 |
| [ATIP-0053](ATIP-0053-mcp-skills.md) | MCP Skills extension | 확인 안 됨 | not cited | L2 | draft | mandatory | 1.0 |
| [ATIP-0054](ATIP-0054-mcp-progress.md) | MCP progress notifications | 확인 안 됨 | 0/1, 1 not run | L2 | draft | optional | 1.0 |
| [ATIP-0055](ATIP-0055-mcp-tasks.md) | MCP Tasks extension | 확인 안 됨 | not cited | L2 | draft | optional | 1.0 |

## Governance

| Id | Title | State | Checks | Level | Status | Requirement | Revision |
| --- | --- | --- | --- | --- | --- | --- | --- |
| [ATIP-0000](ATIP-0000.md) | Numbered specifications | 확인 안 됨 | not cited | — | draft | mandatory | 1.0 |

## Packages

| Package | Version | State | Checks | Manifest |
| --- | --- | --- | --- | --- |
| `atip` | 0.6.0 | — | — | [`crates/atip/Cargo.toml`](../crates/atip/Cargo.toml) |
| `atip-check` | 0.7.0 | 돈다 | 55/67, 12 not run | [`crates/atip-check/Cargo.toml`](../crates/atip-check/Cargo.toml) |
| `@journeykit/atip` | 0.4.1 | — | — | [`packages/atip/package.json`](../packages/atip/package.json) |

## Open minors

See [MINORS.md](MINORS.md) for the specifications and revisions in each open minor.

### `atip/2`, minor `2.0`

**0 of 55** listed specifications are `candidate`. **55** remain before the minor can close.

## Reading

- **State** comes from the checker's own run against atip (`atip check` at L2, deep, command line binding: the CI job "atip check of atip"); the key is above the layer summary. It says that checks cite the specification and passed, not that every sentence of it is checked. `안 쓰임` (no app reaches it) does not apply to a specification.
- **Checks** is `passed/cited`: how many of the checks that cite the specification passed, out of all that cite it, or `not cited` when none does. A check that does not apply to atip (the tool does not offer the feature, such as dry runs) or that could not be proved is named after it, as `not run`.
- **Status** is the status in the specification's own header (`draft`, `candidate`, `stable`, `deprecated`, `withdrawn`). **Level** is the conformance level of its body; individual rules can name another level (see [Levels](LEVELS.md)). **Requirement** says whether a party the specification binds may omit it (`optional`) or not (`mandatory`). **Revision** is the latest revision of the header.
- The layer summary counts the specifications of each layer: `12/30` is 12 of the 30 specifications of the layer. Governance, the specifications outside the `atip/2` contract (`wire: none`), is not counted.
- An open minor closes when all its listed specifications are `candidate` ([D61](../decisions/D61-release-as-draft.md)). Each open minor is counted from [MINORS.md](MINORS.md).
- The packages are the published crates of the Cargo workspace, where `publish` is read through `workspace.package` for a crate that says `publish.workspace = true`, and the npm package. A crate that is not published is left out. `atip-check` takes its state from the run above, since the run checks its binary; the other packages have none, because nothing here records a verification result for them.
- The run is kept in `x-checkRun` of [status.json](status.json), stamped with the version of `atip-check` that ran, and refreshed only by `bun scripts/status.ts --run`, which builds the checker and refuses a run that did not pass. `--write` keeps it. It may be older than the head: `scripts/validate.sh` does not ask for a new run when a crate changes, so a release PR refreshes it (README, Releases).
- What changed is read with `git diff <rev> -- spec/status.json`. The history of the specifications is in [CHANGES.md](CHANGES.md) and the decisions are in `decisions/`.
