# ATIP: Agent Transport-Independent Protocol

ATIP is a protocol between a tool and its agent caller. It fixes how output is selected, the JSON envelope, errors and
their registry, exit status, the `schema` self-description, whole-command input documents, preview and commit for
destructive commands, long-running work, streams, and the guide a tool ships for agents. Today it binds command-line
tools; the spec's binding is the CLI. It is growing beyond the command line to MCP and HTTP APIs under the same
convention ([decisions/D46](decisions/D46-beyond-the-cli.md)).

## Status

Spec 1.6.2 (contract id `atip/1`, the CLI binding). Rust crate `atip` 0.3.2 (`atip/1`; 0.4.0, unreleased, speaks
`atip/2`), checker `atip-check` 0.4.1 (command `atip`, `atip/1`; 0.5.0, unreleased, checks `atip/2` through its CLI,
HTTP and MCP drivers), TypeScript package `@journeykit/atip` 0.2 (`atip/1`; 0.3.0, unreleased, speaks `atip/2`).
[CHANGELOG.md](CHANGELOG.md) lists every version; [decisions/](decisions/README.md) holds the owner's decisions and
their reasons.

## Quick start

### Check a tool

A tool's CI installs a released checker and runs it on the tool's built binary
([approaches/checker.md](approaches/checker.md)). The checker is the binary `atip` for macOS and Linux; it needs a
pseudo-terminal and process groups.

```sh
bunx @journeykit/atip-check check --bin target/release/<tool> --fixture atip.fixture.json --level L2
bun add -g @journeykit/atip-check   # installs the command `atip`: atip check ...
cargo install atip-check           # the same binary from source: atip check ...
```

An HTTP server is checked the same way with `--binding http`: the fixture's `serve.http` entry says how `--bin` starts
as a server, and the checker starts one per copy of the fixture state, sends `POST {base}/<words>` with a JSON body, and
stops it with its process group. An MCP server is checked with `--binding mcp`: the `serve.mcp` entry starts it over
stdio, and every request is a `tools/call` of the umbrella tool of its operation's effect. Two bindings at once
(`--binding cli,mcp`) run the parity checks: the same operation documents and the same answers on both.

```sh
atip check --bin target/release/<server> --binding http --fixture atip.fixture.json --level L2 --deep
atip check --bin target/release/<server> --binding mcp --fixture atip.fixture.json --level L2 --deep
```

The npm package carries static binaries for macOS arm64 and Linux x64 and arm64. A passing check is evidence for a
conformance claim such as "ATIP 2.0 CLI L2"; the spec defines the claim, not the checker. Checker 0.5 checks `atip/2`
tools; a tool on `atip/1` stays on checker 0.4.

### Write a tool in Rust

Link the shared crate from crates.io:

```toml
[dependencies]
atip = "0.4"
```

The crate `atip` 0.4 speaks `atip/2` on the CLI, HTTP and MCP bindings: it projects a clap tree onto the catalog
documents and derives `Input`, OpenAPI 3.1 and MCP `tools/list` from them, and provides the error object with
`refused`, the outcome tables (exit, HTTP status, `isError`), steps and their renderings, the envelope, the CLI
`--input` handling, cursors, plan digests and field projection; its feature `validate` checks documents against
`schema/2/` and the rules of the core. A tool that speaks `atip/1` stays on `atip = "0.3"`. See
[approaches/rust.md](approaches/rust.md).

### Write a tool in TypeScript

For tools on Effect 4 and zod 4:

```sh
bun add @journeykit/atip effect zod
```

`@journeykit/atip` 0.3 speaks `atip/2` (`spec/2/`). `defineOperation` declares an operation with a zod object as its
input; `defineTool` derives the catalog, the registries, each `Input` schema and the OpenAPI document from the
operations and answers every request through one transport-free core, which `runCli`, `fetchHandler` and `mcpHandler`
serve on the CLI, HTTP and MCP bindings (MCP as three tools named by effect: `read`, `write`, `destructive`). The `atip/2` wire shapes are in zod, and
`@journeykit/atip/validate` checks documents against them in a tool's tests. A tool on `atip/1` stays on 0.2. See
[packages/atip/README.md](packages/atip/README.md) and [approaches/typescript.md](approaches/typescript.md).

## Documents

| Path | What |
|---|---|
| [spec/atip-1.md](spec/atip-1.md) | The normative specification (BCP 14 keywords, conformance levels L0, L1, L2). |
| [spec/annex-fields.md](spec/annex-fields.md), [annex-domains.md](spec/annex-domains.md), [annex-schema.md](spec/annex-schema.md) | Normative annexes: field selection and projection (F), argument domains and the pattern dialect (V), command design and self-description rules (S). |
| [schema/](schema/) | JSON Schemas, draft 2020-12, normative for wire shapes. The `$id`s under `https://atip.dev/1/` are placeholders. |
| [examples/](examples/README.md) | Documents that must pass, in `examples/`, and documents that must be rejected, in `examples/invalid/`; plan digest test vectors in `examples/plan-digest/`. |
| [approaches/](approaches/) | Not normative: Rust, TypeScript, the checker, migration, and implementation recommendations. |
| [decisions/](decisions/README.md) | The owner's decisions and their reasons, kept out of the spec. |
| [CHANGELOG.md](CHANGELOG.md) | What each version of the contract and of the crates is. |

## Repository layout

| Path | What |
|---|---|
| `spec/`, `schema/`, `examples/`, `approaches/`, `decisions/` | The documents above. |
| `crates/atip/` | The Rust crate `atip` (`atip/2`). It embeds `crates/atip/schema/`, a copy of `schema/2/` that its test `schema_copy` keeps byte-identical. |
| `crates/atip-check/` | The checker `atip check` (`atip/2`; it builds on the workspace crate `atip` with its feature `validate`), with its drivers (CLI, HTTP and MCP) and the parity checks, and its test subject, a fake tool whose violations are seeds planted one per check and which serves its HTTP binding with `fake serve` and its MCP binding over stdio with `FAKE_MCP` set (`fake-tool/`). |
| `crates/atip-probe/` | Unpublished. The smallest tool that depends on `atip` with default features; its test and `scripts/check_no_jsonschema.sh` prove with `cargo tree` that such a tool does not link `jsonschema`, which only the feature `validate` brings in. |
| `packages/atip/` | The TypeScript package `@journeykit/atip` (`atip/2`), with its own lockfile. |
| `npm/` | The checker's npm packages: `atip-check` (`@journeykit/atip-check`, the launcher of the command `atip`) and `atip-check-<platform>` (the binaries, staged by the release workflow). |
| `scripts/` | `validate.sh` and `check.ts` (validation of the examples), `plan-digest.ts`, `regex-cases.json` and `regex-parity/` (the cross-engine regex record), `check_visibility.sh`, `check_no_jsonschema.sh`. |
| `docs/` | `atip.cli.json` (the checker's generated spec), `atip-vocabulary.tsv` (its value names), `rust-coding-rules.md` (the Rust rules of this workspace). |
| `Cargo.toml`, `rust-toolchain.toml`, `clippy.toml`, `deny.toml`, `justfile`, `.github/workflows/` | The Cargo workspace (one `Cargo.lock`), the pinned toolchain, lint and dependency policy, contributor recipes, CI and release workflows. |

## Development

### Validate the spec and examples

Needs `bun`. `scripts/check.ts` validates the `atip/1` examples with zod: the contract's shapes are its wire shapes in
`scripts/wire-1.ts`, and the JSON Schemas inside the examples (outputs, events, fragments, domains) are converted with
`z.fromJSONSchema`. `scripts/check-2.ts` validates `examples/2/` against `schema/2/` the same way. `scripts/validate.sh` installs the package's dependencies in `packages/atip` from its
lock file when they are missing, never into the repository root, with Bun's cache under `TMPDIR`. With `cargo`, the
Rust regex check is built through the Cargo workspace (build output where `CARGO_TARGET_DIR` points); without it, that
half is reported as skipped.

```sh
export TMPDIR=<a scratch directory>
scripts/validate.sh
```

It prints one line per document, with the reason an invalid one was rejected. It exits non-zero if a valid document
fails, an invalid one is accepted, the spec cites a section that does not exist, or a recorded regex answer differs from
what an engine does. The ECMAScript half of `scripts/regex-cases.json` is recorded with Bun 1.4.4 (Unicode 17.0); a
runtime with another Unicode version fails with "record the cases again". Re-run the cases through both engines and
update the record.

### Rust crates

Needs the toolchain `rust-toolchain.toml` pins (rustup installs it on the first `cargo` call), [just](https://just.systems)
and, for `validate`, `bun`. Builds honour `CARGO_TARGET_DIR`; point it and `TMPDIR` at a scratch volume if the
checkout's disk is not where build output belongs.

```sh
just            # list the recipes
just build      # cargo build --workspace
just test       # cargo test --workspace
just lint       # cargo clippy --workspace --all-targets -D warnings, and scripts/check_visibility.sh
just fmt        # cargo fmt (just fmt-check fails instead of rewriting)
just validate   # scripts/validate.sh: examples, schemas, spec references, plan digest vectors, regex parity
just check      # the checker, `atip check` at L2, on its own fake tool: the default mode, `--deep`, over HTTP and MCP, and parity
just check-http-acme  # the HTTP driver against the TypeScript fetchHandler serving acme (needs bun)
just check-mcp-acme   # the MCP driver against the TypeScript mcpHandler serving acme over stdio (needs bun)
just package    # cargo package of the published crates `atip` and `atip-check` (`just package --list` lists their files)
just ci         # everything .github/workflows/ci.yml runs but `package`
```

Lint levels are set in `[workspace.lints]` in the root `Cargo.toml` and in CI, never in code; a suppression is
`#[expect(lint, reason = "...")]`. Crate sources do not use `pub(super)` or `pub(in ..)`
(`scripts/check_visibility.sh`). A schema edit of `atip/2` is made in `schema/2/` and copied with
`cp schema/2/*.json crates/atip/schema/`; the crate's test `schema_copy` fails while the two differ. The crate's test
`examples_verdict` gives every document under `examples/2/` the verdict `scripts/check-2.ts` gives it.

### TypeScript package

Needs Bun 1.4.4; the smoke step needs Node too.

```sh
cd packages/atip
bun install --frozen-lockfile
bun run typecheck   # tsc over src/ and test/ (test/define-types.test.ts holds the negative type tests)
bun run test        # bun test: every exchange of examples/2 replayed, the catalog, the wire-shape parity
bun run build       # dist/: ESM JavaScript and .d.ts
bun run smoke       # the built package loaded by Node and by Bun
```

A schema edit in `schema/2/` is made in `packages/atip/src/wire.ts` too, its zod form; the package's
`test/wire-parity.test.ts` holds the zod form to the JSON Schemas' verdict on every example of `examples/2/`.

### Releases

A release is a version bump on main and a tag. Each tag must name its package's version.

| Tag | Publishes | Version in |
|---|---|---|
| `atip-crate-vX.Y.Z` | crate `atip` | `crates/atip/Cargo.toml` |
| `atip-check-vX.Y.Z` | binaries for each platform, the npm packages, crate `atip-check` | `crates/atip-check/Cargo.toml` |
| `atip-ts-vX.Y.Z` | `@journeykit/atip` | `packages/atip/package.json` |

A checker release that needs a new `atip` waits for it on crates.io, so push the crate tag first or together. The
TypeScript workflow checks, tests, builds and runs `npm publish --provenance --access public`; a version with a hyphen
goes to the dist-tag `next`. The workflows are in `.github/workflows/`.

## The checker's own claim

`atip` is **ATIP 2.0 CLI L2**. Its operations only read, and none streams or runs long, so the checks of writes,
destructive previews, long-running work and streams do not apply to it. CI builds the release binary and checks the
claim with it, every MUST of L2 included:

```sh
PATH="$PWD/target/release:$PATH" atip check --bin atip --fixture crates/atip-check/tests/self/atip.fixture.json --level L2 --deep
```

What changed for callers of `atip` between versions is in [CHANGELOG.md](CHANGELOG.md).

## Related

ATIP was written for [canon](https://github.com/journeyWorker/canon) (npm `@journeykit/canon`) and
[lute](https://github.com/journeyWorker/lute), both Rust and clap. canon is the source of the translated examples and
the reference implementation ([approaches/migration.md](approaches/migration.md)).

## License

MIT; see [LICENSE](LICENSE).
