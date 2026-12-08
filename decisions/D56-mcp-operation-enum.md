# D56. Each MCP tool declares its operations in an enum

Date: 2026-12-02 · Version: 2.0 (draft) · Where: `spec/binding-mcp.md` 5.2.1, `spec/core.md` 12.2.2, `packages/atip`, `crates/atip`

Approved by the owner on 2026-12-02 through the decision queue, choosing the option "enum으로 선언" out of
"enum으로 선언" and "문자열 유지"; he added no words.

In `tools/list`, the `inputSchema` of `read`, `write` and `destructive` declares `operation` as a string with an `enum`
of the operation ids of the tool's effect, in the order of the tree that `schema` answers to the caller; `maxLength` and
`pattern` go, because the `enum` says the valid values once. A tool with no operation of its effect is not listed, since
an `enum` is never empty. This refines [D50](D50-mcp-umbrella-tools.md): the tools stay at most three, by effect, and a
call outside the `enum` is still refused by the call as before. What an operation takes is still found through `schema`.

The ground is the owner's criterion for the MCP grouping, round trips and wrong calls and not tokens
(`proposals/standards-alignment.md` 6.7). The measured tools of the team's CLI tool (8 days, 37 sessions, 775 round trips) carry the
operation names in an `enum`, and a wrong operation name was 5 of 725 calls, against 18 for argument names, which no
list carries. A schema says its valid values, so a host that checks arguments against `inputSchema` catches a wrong
operation id before the call.

The cost, measured, is that `tools/list` grows by the operation ids, once each: 382 bytes for acme's 26 operations and
4,671 bytes for the 255 of the team's CLI tool.

Two rules follow from the list being a function of the catalog, and they are the atip owner agent's choice, which the
owner may change. The `enum` follows the tree `schema` answers to that caller, so a deployment that omits operations for
a caller omits them from the `enum` too, and `cacheScope` is `public` when every caller gets the same list and
`private` when the list depends on the caller. And `ttlMs` is the deployment's choice as for `server/discover`, no
longer than it is willing to serve a stale `enum`.
