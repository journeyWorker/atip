**Confirmed 2026-12-01.** Asked how to structure it, the owner chose `atip/2`, split into a core and bindings, as
CloudEvents splits its core from its HTTP and Kafka bindings. The core holds operations, the input document, the
envelope, error conditions, effects, preview and commit, paging, accepted work, streams and the self-description. The
bindings are the CLI (argv, exit status, stdout), HTTP (method, route, a status per condition) and MCP (`tools/list`,
annotations from effects, `structuredContent`, `isError`). `next` and `hint` name an operation and its arguments in
place of a command line. The move is a clean cutover with no second path: canon, lute and `atip-check` move with it.
