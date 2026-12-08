# D49. The design of atip/2: one core, three bindings

Date: 2026-12-01 · Version: 2.0 (draft) · Where: `proposals/atip-2.md`, then `spec/atip-2.md` and its binding documents

> 그 나 이제 잘꺼니까.. 묻지말고 위임할게. 승인위임

The owner delegated approval for this work to the atip owner agent on 2026-12-01. The agent took this decision
under that delegation after the proposal passed one review round with no blocking finding. The owner may reopen it.

`proposals/atip-2.md` is the design of `atip/2` that D46 asked for. The spec is written from it. It settles these
choices:

- **Wire.** The whole envelope is the payload on every transport, as in CloudEvents structured mode. HTTP failures
  carry the atip envelope, never RFC 9457 problem details, because one failure shape then serves three transports.
- **Operations.** An operation id is the path words joined by `_` (`finding_close`). The CLI command is
  `finding close`, the HTTP route is `POST {base}/finding/close` and the MCP tool name is `finding_close`.
- **Input.** The input is one JSON object with named arguments only. A position exists only on the CLI.
- **Outcome.** `error.refused` replaces the exit status as the fact that travels on every binding. Each binding maps
  conditions to its own outcome signal: exit status, HTTP status or `isError`.
- **Next steps.** `meta.next` and `error.hint` name `{operation, arguments}` and never hold a command line.
- **Core codes.** A core code is renamed only where its name is false away from a command line:
  - `USAGE` becomes `INPUT_INVALID`.
  - `UNKNOWN_COMMAND` becomes `OPERATION_NOT_FOUND`.
  - `COMMAND_REQUIRED` becomes `OPERATION_REQUIRED`.
  - `OPERATION_REUSED` becomes `IDEMPOTENCY_KEY_CONFLICT`, and `--operation` becomes `idempotencyKey`.
  - `AUTHENTICATION_REQUIRED` is added.
- **Accepted work.** A tool reports accepted work through `meta.work` and its own monitor operation. MCP tasks are
  not used in 2.0.
- **HTTP method.** Every operation uses HTTP `POST`, including `read` operations. `QUERY` (RFC 10008) is not added
  later as a second form. A caller learns that a repeat is safe from `effect`. Changing the method afterwards would be
  a major change, so the choice is made once.
- **Records overridden.** This record replaces these earlier records where `atip/2` departs from them:
  - D2 and D15: `exit` in the registry.
  - D5 and D38: `schema [PATH]...` in favour of `schema` with an operation id.
  - D6: operands in `--input`.
  - D11.9 and D12.2: the core code names listed above.

  These records still describe `atip/1`.

Still open: which tool first proves the MCP binding. The proposal recommends the team's CLI tool, which is pending that tool's owner.

Amended by [D65](D65-four-level-rows.md) (2026-12-03): the owner set four levels the design table (`proposals/atip-2.md`) did not give: effects (`ATIP-0008`) at L0, the MCP umbrella tools, derived `tools/list` and `server/discover` instructions from L1, the HTTP registry entry URL a MUST from L1 (SHOULD at L0), and paging mandatory on every list.
