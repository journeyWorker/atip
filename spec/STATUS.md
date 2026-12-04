# ATIP status

**0 of 55** specifications in minor `2.0` are `candidate`; the minor closes when all are ([D61](../decisions/D61-release-as-draft.md)).

Generated from `spec/status.json` by `bun scripts/status.ts --write`. Do not edit by hand.

## Reading

- A row is one numbered specification or one published package. The specifications sit under the layer of their part, the packages under **Packages**. The layer summary at the top counts the specifications of each layer: `num/den` is the specifications that have the status or the level, out of those of the layer. Governance holds the specifications outside the `atip/2` contract (`wire: none`) and is not counted.
- A specification's own status (`draft`, `candidate`, `stable`, `deprecated`, `withdrawn`) is the `Status` column. The run state that the shared schema calls `status` is empty for every row: this repository records no verification result per specification or package.
- **Level** is the conformance level of the specification's body; individual rules can name another level. See [Levels](LEVELS.md). **Requirement** says whether a party the specification binds may omit it (`optional`) or not (`mandatory`). **Revision** is the latest revision of the header.
- An open minor closes when all its listed specifications are `candidate` ([D61](../decisions/D61-release-as-draft.md)). Each open minor is counted from [MINORS.md](MINORS.md).
- The packages are the published crates of the Cargo workspace, where `publish` is read through `workspace.package` for a crate that says `publish.workspace = true`, and the npm package. A crate that is not published is left out.
- What changed is read with `git diff <rev> -- spec/status.json`. The history of the specifications is in [CHANGES.md](CHANGES.md) and the decisions are in `decisions/`.

## Layer summary

| Layer | draft | candidate | stable | deprecated | withdrawn | L0 | L1 | L2 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Core | 30/30 | 0/30 | 0/30 | 0/30 | 0/30 | 9/30 | 15/30 | 6/30 |
| CLI binding | 8/8 | 0/8 | 0/8 | 0/8 | 0/8 | 2/8 | 4/8 | 2/8 |
| HTTP binding | 10/10 | 0/10 | 0/10 | 0/10 | 0/10 | 5/10 | 2/10 | 3/10 |
| MCP binding | 7/7 | 0/7 | 0/7 | 0/7 | 0/7 | 2/7 | 2/7 | 3/7 |
| Governance | — | — | — | — | — | — | — | — |
| Packages | — | — | — | — | — | — | — | — |
| **Total** | 55/55 | 0/55 | 0/55 | 0/55 | 0/55 | 18/55 | 23/55 | 14/55 |

## Core

| Id | Title | Level | Status | Requirement | Revision |
| --- | --- | --- | --- | --- | --- |
| [ATIP-0001](ATIP-0001-envelope.md) | Response envelope | L0 | draft | mandatory | 2.0 |
| [ATIP-0002](ATIP-0002-errors.md) | Errors | L0 | draft | mandatory | 1.0 |
| [ATIP-0003](ATIP-0003-warnings.md) | Warnings | L0 | draft | optional | 1.0 |
| [ATIP-0004](ATIP-0004-versions.md) | Versions | L0 | draft | mandatory | 3.0 |
| [ATIP-0005](ATIP-0005-caller-tolerance.md) | Caller tolerance | L0 | draft | mandatory | 1.0 |
| [ATIP-0006](ATIP-0006-redaction.md) | Redaction | L0 | draft | mandatory | 1.0 |
| [ATIP-0007](ATIP-0007-caller-identity.md) | Caller identity | L0 | draft | mandatory | 1.0 |
| [ATIP-0008](ATIP-0008-effects.md) | Effects | L0 | draft | mandatory | 2.0 |
| [ATIP-0009](ATIP-0009-conformance.md) | Conformance | L0 | draft | mandatory | 2.0 |
| [ATIP-0018](ATIP-0018-operations.md) | Operations | L1 | draft | mandatory | 3.0 |
| [ATIP-0019](ATIP-0019-input-document.md) | Input document | L1 | draft | mandatory | 4.0 |
| [ATIP-0020](ATIP-0020-argument-domains.md) | Argument domains | L1 | draft | optional | 1.0 |
| [ATIP-0021](ATIP-0021-steps.md) | Steps | L1 | draft | mandatory | 1.0 |
| [ATIP-0022](ATIP-0022-catalog.md) | Catalog | L1 | draft | mandatory | 1.0 |
| [ATIP-0023](ATIP-0023-argument-constraints.md) | Argument constraints | L1 | draft | mandatory | 1.0 |
| [ATIP-0024](ATIP-0024-request-processing.md) | Request processing | L1 | draft | mandatory | 1.0 |
| [ATIP-0025](ATIP-0025-binding-projection.md) | Binding projection | L1 | draft | mandatory | 1.0 |
| [ATIP-0026](ATIP-0026-catalog-search.md) | Catalog search | L1 | draft | optional | 1.0 |
| [ATIP-0027](ATIP-0027-operation-design.md) | Operation design | L1 | draft | mandatory | 2.0 |
| [ATIP-0028](ATIP-0028-paging.md) | Paging | L1 | draft | mandatory | 2.1 |
| [ATIP-0029](ATIP-0029-field-paths.md) | Field paths | L1 | draft | optional | 1.0 |
| [ATIP-0030](ATIP-0030-field-selection.md) | Field selection | L1 | draft | optional | 1.0 |
| [ATIP-0031](ATIP-0031-query-profile.md) | Query profile | L1 | draft | optional | 1.0 |
| [ATIP-0032](ATIP-0032-included-relations.md) | Included relations | L1 | draft | optional | 1.0 |
| [ATIP-0041](ATIP-0041-preview-commit.md) | Preview and commit | L2 | draft | mandatory | 2.0 |
| [ATIP-0042](ATIP-0042-dry-run.md) | Dry run | L2 | draft | optional | 1.0 |
| [ATIP-0043](ATIP-0043-idempotency-keys.md) | Idempotency keys | L2 | draft | optional | 1.0 |
| [ATIP-0044](ATIP-0044-accepted-work.md) | Accepted work | L2 | draft | optional | 1.0 |
| [ATIP-0045](ATIP-0045-streams.md) | Streams | L2 | draft | optional | 1.0 |
| [ATIP-0046](ATIP-0046-guides.md) | Guides | L2 | draft | mandatory | 1.0 |

## CLI binding

| Id | Title | Level | Status | Requirement | Revision |
| --- | --- | --- | --- | --- | --- |
| [ATIP-0010](ATIP-0010-cli-json-mode.md) | CLI JSON mode | L0 | draft | mandatory | 1.0 |
| [ATIP-0011](ATIP-0011-cli-exit-status.md) | CLI exit status | L0 | draft | mandatory | 1.0 |
| [ATIP-0033](ATIP-0033-cli-command-line.md) | CLI command line | L1 | draft | mandatory | 1.0 |
| [ATIP-0034](ATIP-0034-cli-input.md) | CLI input document | L1 | draft | mandatory | 1.0 |
| [ATIP-0035](ATIP-0035-cli-help.md) | CLI help and discovery | L1 | draft | mandatory | 2.0 |
| [ATIP-0036](ATIP-0036-cli-artifacts.md) | CLI artifacts | L1 | draft | optional | 1.0 |
| [ATIP-0047](ATIP-0047-cli-batches.md) | CLI batches | L2 | draft | optional | 2.0 |
| [ATIP-0048](ATIP-0048-cli-streams.md) | CLI streams | L2 | draft | optional | 1.0 |

## HTTP binding

| Id | Title | Level | Status | Requirement | Revision |
| --- | --- | --- | --- | --- | --- |
| [ATIP-0014](ATIP-0014-http-status.md) | HTTP status | L0 | draft | mandatory | 1.0 |
| [ATIP-0015](ATIP-0015-http-problem-details.md) | HTTP problem details | L0 | draft | mandatory | 2.0 |
| [ATIP-0016](ATIP-0016-http-caching.md) | HTTP caching | L0 | draft | mandatory | 1.0 |
| [ATIP-0017](ATIP-0017-http-authentication.md) | HTTP authentication | L0 | draft | optional | 1.0 |
| [ATIP-0037](ATIP-0037-http-request.md) | HTTP request | L1 | draft | mandatory | 3.0 |
| [ATIP-0038](ATIP-0038-http-request-order.md) | HTTP request order | L0 | draft | mandatory | 3.0 |
| [ATIP-0049](ATIP-0049-http-idempotency-key.md) | HTTP Idempotency-Key header | L2 | draft | optional | 1.0 |
| [ATIP-0050](ATIP-0050-http-streams.md) | HTTP streams | L2 | draft | optional | 1.0 |
| [ATIP-0051](ATIP-0051-http-accepted-work.md) | HTTP accepted work | L2 | draft | optional | 1.0 |
| [ATIP-0052](ATIP-0052-http-openapi.md) | Derived OpenAPI document | L1 | draft | mandatory | 1.0 |

## MCP binding

| Id | Title | Level | Status | Requirement | Revision |
| --- | --- | --- | --- | --- | --- |
| [ATIP-0012](ATIP-0012-mcp-revision.md) | MCP revision | L0 | draft | mandatory | 2.0 |
| [ATIP-0013](ATIP-0013-mcp-result.md) | MCP result | L0 | draft | mandatory | 2.0 |
| [ATIP-0039](ATIP-0039-mcp-call.md) | MCP call | L1 | draft | mandatory | 1.0 |
| [ATIP-0040](ATIP-0040-mcp-tools.md) | MCP tools | L1 | draft | mandatory | 1.0 |
| [ATIP-0053](ATIP-0053-mcp-skills.md) | MCP Skills extension | L2 | draft | mandatory | 1.0 |
| [ATIP-0054](ATIP-0054-mcp-progress.md) | MCP progress notifications | L2 | draft | optional | 1.0 |
| [ATIP-0055](ATIP-0055-mcp-tasks.md) | MCP Tasks extension | L2 | draft | optional | 1.0 |

## Governance

| Id | Title | Level | Status | Requirement | Revision |
| --- | --- | --- | --- | --- | --- |
| [ATIP-0000](ATIP-0000.md) | Numbered specifications | — | draft | mandatory | 1.0 |

## Packages

| Package | Version | Manifest |
| --- | --- | --- |
| `atip` | 0.5.0 | [`crates/atip/Cargo.toml`](../crates/atip/Cargo.toml) |
| `atip-check` | 0.6.0 | [`crates/atip-check/Cargo.toml`](../crates/atip-check/Cargo.toml) |
| `@journeykit/atip` | 0.3.1 | [`packages/atip/package.json`](../packages/atip/package.json) |

## Open minors

See [MINORS.md](MINORS.md) for the specifications and revisions in each open minor.

### `atip/2`, minor `2.0`

**0 of 55** listed specifications are `candidate`. **55** remain before the minor can close.
