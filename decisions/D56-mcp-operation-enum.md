# D56. Each MCP tool declares its operations in an enum

Date: 2026-12-02 · Version: 2.0 (draft) · Where: `spec/binding-mcp.md` 5.2.1, `spec/core.md` 12.2.2, `packages/atip`, `crates/atip`

Approved by the owner on 2026-12-02 through the decision queue (ticket 37), choosing the option "enum으로 선언" out of
"enum으로 선언" and "문자열 유지"; he added no words.

In `tools/list`, the `inputSchema` of `read`, `write` and `destructive` declares `operation` as a string with an `enum`
of the operation ids of the tool's effect, in the order of the catalog's `tree.operations`; `maxLength` and `pattern`
go, because the `enum` says the valid values once. A tool with no operation of its effect is not listed, since an
`enum` is never empty, and `ttlMs` is the deployment's choice as for `server/discover`, since the list now follows the
catalog. This refines [D50](D50-mcp-umbrella-tools.md): the tools stay three by effect, and a call outside the `enum`
is still refused by the call as before.

A schema says its valid values, so a client or a model host that checks arguments against `inputSchema` catches a wrong
operation id before the call, and a model reads the ids where it chooses the argument. The cost is that `tools/list`
grows by the operation ids, once each, and is no longer the same for every tool: a new version of a tool that adds or
removes an operation changes it.
