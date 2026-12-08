# D53. Follow the global standards first; add only what atip needs

Date: 2026-12-01 · Version: 2.0 (draft) · Where: `spec/binding-http.md`, `spec/binding-mcp.md`; amends D49

> 최대한 mcp, http 표준까지 포괄할 수 있게 atip 규약을 개선하는게 베스트라고 봐. 결국 atip 의 목적은 적은 컨텍스트,
> 에이전트가 한번 배운거로 어디서든 쓴다. 이니까.

> 글로벌하게 쓰이는 RFC 나 MCP 표준을 최대한 준수하고 거기에 우리가 필요로하는 추가를 넣는게 좋다고 봐.

> HTTP 는 가능하면 query method 를 쓰렴. 이미 널리 지원하고 있는걸 확인을 다 했단다.

> 그리고 지금 url 설계 하우스 룰이랑. cel 활용, mongodb 스타일 쿼리방식도 다 체크해야지.

atip exists so that an agent spends little context and uses what it learned once everywhere. A binding therefore
follows the standard its transport already has, as far as that standard goes: the HTTP RFCs for HTTP, the MCP
specification for MCP. atip adds only what it needs on top, as extensions those standards allow.

This amends D49, which the atip owner agent took under delegation:

- **HTTP method.** A `read` operation uses the `QUERY` method (RFC 10008) where it can. "Every operation is a `POST`"
  is withdrawn.
- **The rest of the HTTP and MCP bindings** are reviewed against the standards: status codes, the failure body, and
  the MCP features the binding left out. The review also covers the house rules for URL design and for reads (a
  Mongo-style JSON query, conditions as CEL expressions), and how oRPC maps one contract to HTTP.
- **gRPC.** Whether the team's other products intend to use gRPC is asked of their owners, so the core leaves room for it
  if they do.
