---
id: ATIP-0012
title: MCP revision
status: draft
requirement: mandatory
binds: [tool]
wire: atip/2
depends: []
x-level: L0
revisions:
  - {rev: "1.0", date: "2026-12-03", class: major, author: atip-COL, reviewer: Spec2Review, summary: "first numbered draft: the MCP revision, the protocol fields of every request and `server/discover`, moved from the MCP binding without a change of rule"}
---

# ATIP-0012: MCP revision

This specification defines, in the `atip/2` contract, which MCP revision the server speaks, the protocol fields of every request, and `server/discover`.

The key words MUST, MUST NOT, REQUIRED, SHOULD, SHOULD NOT, RECOMMENDED, MAY and OPTIONAL are to be read as in BCP 14 (RFC 2119, RFC 8174) when, and only when, they appear in all capitals.

## 1. MCP revision

1.1. **MCP revision.** The MCP binding is written against MCP `2026-07-28` and no other revision. There is no handshake:
every request carries its protocol version and the client's capabilities in `params._meta` (section 2), `server/discover`
describes the server (3.1), and a request of another revision is refused as `2026-07-28` defines (2.2). The binding
uses `server/discover`, `tools/list`, `tools/call`, `notifications/progress` (with `progressToken`), `resultType`, the
caching hints `ttlMs` and `cacheScope`, JSON-RPC 2.0 errors, and at L2 the MCP Tasks extension
(`io.modelcontextprotocol/tasks`, `spec/binding-mcp.md` 7.2) and the MCP Skills extension (`io.modelcontextprotocol/skills` with `resources`,
`spec/binding-mcp.md` 5.3). Transport framing (stdio or Streamable HTTP) and HTTP transport headers belong to the MCP library the server uses.
An ATIP MCP server keeps no protocol session state across requests: every context or resource handle is passed
explicitly as a named argument in the input document. Results of `resultType: "input_required"` (multi round-trip
requests), the MCP Events extension, prompts, and requests from the server to the client are not used (`spec/binding-mcp.md` 2.2.4, 5.3).

## 2. Protocol fields of every request

2.1. **Per-request fields.** Every request the server receives is read as MCP `2026-07-28` reads it, before anything the MCP binding defines: `params._meta` carries `io.modelcontextprotocol/protocolVersion` and
`io.modelcontextprotocol/clientCapabilities`, which MCP requires on every request, and
`io.modelcontextprotocol/clientInfo`, which it recommends. A request that lacks a required field is malformed and is
answered with the JSON-RPC error `-32602` (`Invalid params`). An `initialize` request, which carries none of them, is
such a request; its error names the supported revision in `error.data` (`{"supported": ["2026-07-28"]}`), as MCP asks
of a server that supports only per-request metadata. The server keeps nothing from one request for the next.

2.2. **Another revision.** A request whose `io.modelcontextprotocol/protocolVersion` is not `2026-07-28` is answered
with the JSON-RPC error `-32022` (`UnsupportedProtocolVersion`), `error.data` `{"supported": ["2026-07-28"],
"requested": "<the version asked for>"}`, and is not processed further.

2.3. **Methods.** At L0 and L1, the server answers `server/discover` (3.1), `tools/list` (`spec/binding-mcp.md` 5.2) and `tools/call`
(`spec/binding-mcp.md` 2.1). At L2, the server also answers the methods of the Skills extension and resources (`skills/list`, `skills/get`,
`resources/list`, `resources/templates/list`, `resources/read`, `spec/binding-mcp.md` 5.3) and, when the server offers an `async` operation,
the methods of the Tasks extension (`tasks/get`, `tasks/update`, `tasks/cancel`, `subscriptions/listen`, `spec/binding-mcp.md` 7.2). Any other
request method is answered with the JSON-RPC error `-32601` (`Method not found`). A notification from the client gets no
answer.

2.4. **Framing failures (Table T10).**

| Situation | MCP response |
|---|---|
| Invalid JSON or malformed JSON-RPC frame | JSON-RPC `error` `-32700` (`Parse error`) or `-32600` (`Invalid Request`), from the MCP transport layer |
| `params._meta` lacks `io.modelcontextprotocol/protocolVersion` or `io.modelcontextprotocol/clientCapabilities` (an `initialize` request among them) | JSON-RPC `error` `-32602` (`Invalid params`), 2.1 |
| `io.modelcontextprotocol/protocolVersion` is not `2026-07-28` | JSON-RPC `error` `-32022`, `error.data` `{supported: ["2026-07-28"], requested}` (2.2) |
| An unsupported JSON-RPC method (2.3) | JSON-RPC `error` `-32601` (`Method not found`) |
| Unhandled crash before an envelope can be built | JSON-RPC `error` `-32603` (`Internal error`) |

## 3. `server/discover`

3.1. **`server/discover`.** The server answers `server/discover` (a request with only the protocol fields of section 2 in
its params) with a result that has `resultType: "complete"`, `supportedVersions: ["2026-07-28"]`, `capabilities`, the
`instructions` of `spec/binding-mcp.md` 5.1.3, `_meta["io.modelcontextprotocol/serverInfo"]` (the tool's name and version), and the caching
hints MCP requires of it (`cacheScope: "public"`, since the result names no caller, and `ttlMs`, an integer of at least
`0` chosen by the deployment):

- At L1, `capabilities` holds `tools: {}` (the list is that of the catalog the server serves, which does not change while
  the server runs, so there is no `listChanged`).
