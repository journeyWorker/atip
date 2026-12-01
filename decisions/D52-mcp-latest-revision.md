# D52. The MCP binding follows the latest MCP revision only

Date: 2026-12-01 · Version: 2.0 (draft) · Where: `spec/binding-mcp.md` 1.2 and the sections that follow from it

> mcp 는 최신 mcp protocol 기반이지.

> 자 최신으로만 하면돼.

The MCP binding is written against the latest MCP revision, `2026-07-28`, and no other. Until now it relied only on
the members that `2025-11-25` and `2026-07-28` define alike, and the adapters and the checker spoke both. Serving two
revisions is a second path, and D46 forbids one.

A server therefore takes no `initialize` handshake. Every request carries the protocol version in `_meta`, and
`server/discover` describes the server. A request of another revision is refused as that revision says.

Which of the latest revision's own features the binding uses beyond this stays open: the Tasks extension for accepted
work, an input-required result, and the list caching fields. The owner and the atip owner agent are discussing them.
