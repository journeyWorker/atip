# Proposal: one declaration, three surfaces: `atip/2` against the standards and the house URL rules

Status: proposal, 2026-12-01, written against `spec/` at `bccd169` (2.0.0-draft). Not normative. It answers
[decisions/D53](../decisions/D53-standards-first.md) and records no decision of its own.

After reading it the owner can decide the ten questions of section 11, and the spec writer can rewrite
`spec/binding-http.md`, `spec/binding-mcp.md` and the touched parts of `spec/core.md` from sections 4 to 7 without
choosing anything else.

Evidence marks: **(V)** means the source was fetched and read in this session, at the address section 12 lists under
the key given (`S2 §15.5.21` is RFC 9110 section 15.5.21); **(R)** means recalled and to be confirmed before the spec
cites it; **(L)** means a local file or team-memory work read in this session, listed in section 3.1. An estimate of
effort is marked as an estimate.

## 1. Summary

Two forms pull against each other. A resource-oriented URL (a collection, five standard operations, the item's id
in the path) reads well to HTTP tooling and to people. An operation-oriented form (one name, one input document) is
the same on the CLI, on HTTP and in MCP, which is atip's purpose. This proposal weighs three designs against the
house URL rules, that uniformity, the global standards and what atip has already proved (section 4, opening), and
recommends the third: **an operation is declared once, as `{collection}.{verb}` with one input document, and each
surface is a mechanical fold of that declaration.** The HTTP fold comes out in the house's resource shape; the CLI
and MCP stay one name and one document; a caller converts a `next` step to any surface from the catalog alone
(4.13). It is an improved version of the house URL rules, not an application of them: section 4.14 lists the lines
of that document that would change. The house rules leave the envelope, the status codes and the error body open;
this proposal fills that gap from RFC 9110, RFC 9457 and RFC 10008. The MCP binding keeps the three umbrella tools
of D50 and gains the two extensions MCP has for what atip already does.

| Area | Today | Proposed |
|---|---|---|
| Operation id | words joined by `_` (`member_list`); groups of any depth | `{collection}.{verb}` (`members.list`), or a root verb (`schema`); five standard verbs with fixed shapes (4.1) |
| Route and method | `POST {base}/member/list` for everything | Folded from the name and the effect: `GET /v1/members`, `QUERY /v1/members`, `GET /v1/members/{id}`, `POST`, `PATCH`, `DELETE`, and `…/{verb}` for an action (4.2) |
| Where arguments travel | all in the JSON body | the item's `id` in the path; the six control arguments as URL parameters; the key in `Idempotency-Key`; the rest in the JSON body (4.3) |
| Version segment | none | `/v1`: the tool's surface, declared in the catalog; the contract version stays in `meta` (4.2) |
| Status | 400 for every input error; 503 for a rate limit; 500 for every negative outcome; 200 for a preview | 422 for a wrong value; 429 for a rate or quota limit; 422 for a negative verdict; 201 for a create; 202 for a preview; the rest stay and are justified against RFC 9110 (4.5) |
| Failure body | the envelope, `application/json` | `application/problem+json`: an RFC 9457 object whose extension members are the envelope's own (4.6) |
| A list's answer | `data` of the tool's choosing, `meta.page` | `data.items` and `meta.page` on every binding (4.4) |
| Preview and commit | `commit`, `planDigest` in the body | the same two control arguments, in the URL; `If-Match` is not conformant here (4.9) |
| Accepted work | 202, no `Location` | 202 with `Location` when the monitor is a `GET`; `Prefer` is not read (4.8) |
| Caching | not stated | `Cache-Control` on every answer; `ETag` and `304` for `schema` and guides (4.10) |
| Discovery | OpenAPI 3.1.1 | OpenAPI 3.2.1, which describes `QUERY` (4.11) |
| Reads with conditions | each tool's own arguments | reserved arguments `where`, `sort`, `include`; the collection declares its fields (5) |
| MCP accepted work | the monitor operation only | an MCP task when the client declares the extension; the monitor otherwise (6.2) |
| MCP guides | `skills_show` through `read` | `skills.list` and `skills.get`, and also the Skills extension as a derived surface (6.4) |
| MCP input-required results | forbidden | still forbidden (6.3) |

Section 11 lists the decisions that are the owner's.

## 2. The principle, as a rule a binding can be tested against

"Standards first, atip adds extensions" is five rules. Each has a test that the checker or a reviewer can run on the
recorded exchanges of `examples/<binding>/`.

| # | Rule | Test |
|---|---|---|
| P1 | **True under the standard alone.** Whatever the transport's own signals say is true: the method's safety and idempotency, the status code's class and meaning, the media type, cacheability, `isError`, a tool annotation, a `resultType`. | Read an exchange knowing only RFC 9110 (or only MCP) and nothing of atip. No conclusion drawn is false, and no failed operation reads as a success. |
| P2 | **The standard's signal is sent, and it is derived.** Where the standard has a signal for a fact the envelope states, the binding sends it, computed from the envelope and the catalog by a fixed rule. It is never chosen at a call site and never the only carrier of a fact. | Remove every transport signal. The envelope alone still tells the caller everything. Recompute each signal; it equals what was sent. |
| P3 | **Same semantics, or not at all.** A core member travels in a standard field only when the field's defined semantics are the member's. A field that only resembles it is not used. | For each header or MCP field the binding uses, the standard's definition and the core's definition say the same thing. |
| P4 | **Additions only where the standard opens a place.** atip's own facts travel in RFC 9457 extension members, OpenAPI `x-` members, MCP `structuredContent`, and MCP extensions. A binding defines no header, status code, method or JSON-RPC method of its own, and redefines no standard member. | List every member and field of an exchange. Each is the standard's, or sits in a place the standard names for extensions. |
| P5 | **What binds, and what is weighed.** A published standard (an RFC, a released MCP revision) binds. The house URL rules and an Internet-Draft are weighed: followed where P1 to P4 hold and where the three surfaces stay one interface. Where the proposal departs from one, it says so and says what would change in it. | Every rule of a binding cites what it follows and its status. |

P2 is what keeps one core over three bindings, and a fourth (9): the envelope stays complete, and a binding only adds
the signals its transport already has.

Where a rule below departs from a SHOULD of a standard, the departure and its reason are stated in place. There are
three: the two-letter member `ok` in a problem object (4.6), a relative `type` (4.6), and 409 where a draft suggests
422 (4.7).

**The current draft against P1 and P2.** These are the departures the rest of this proposal removes.

| Today | Fails | Because |
|---|---|---|
| `POST {base}/member/list` | P2 | HTTP has a signal for "safe", the method (V S1 §2), and one for "this item", its URL |
| 503 for a rate limit | P1 | 503 says the server is overloaded or in maintenance (V S2 §15.6.4); 429 says the caller sent too many requests (V S5 §4) |
| 500 for `LINT_FAILED` | P1 | 500 says the server met an unexpected condition (V S2 §15.6.1); the lint ran and answered |
| 400 for a wrong value | P2 | 422 exists for content that is well-formed and cannot be processed (V S2 §15.5.21) |
| The envelope as `application/json` on a failure | P2 | HTTP APIs have a registered failure format (V S4 §3) |
| No `Cache-Control` | P1 | 404, 405, 410 and 501 are heuristically cacheable (V S2 §15.5.5, §15.5.6, §15.5.11, §15.6.2) |
| MCP accepted work without tasks | P2 | MCP has an extension for it (V S15) |

## 3. What was read

### 3.1. House rules: found and not found

| Source | Found | What it says |
|---|---|---|
| **The house URL rules** (L): `projects/agent-memory/2026-11-19-url-design/` in the team's shared storage, pages 01 to 08; the rules are `05-rules.md`; team memory `MEM-VIV-2611-0218-0` carries them | Yes. The whole folder was read | Approved by the operator on 2026-11-19 in two answers; `07-revision.md` is what he answered. `/v1/{collection}`, plural kebab-case. Five standard operations: `GET` list, `GET` get, `POST` create, `PATCH` update, `DELETE` delete. A list with conditions is `QUERY /v1/{collection}?limit=&cursor=` with a JSON body `{where, sort, include}`. `limit` and `cursor` are URL parameters, never members of a body. An action is a kebab-case verb as the last segment (`POST /v1/works/{id}/contest`), decided against the colon. A read action is `QUERY` when it takes a body and `GET` when it takes none. The name is `{collection}.{verb}`; the effect is atip's three; method and path follow from the name and the effect. The id travels in the path and is the CLI operand. Section 5 lists the stacks on which `QUERY` was run. **Section 7 leaves open the envelope, error bodies, status codes and pagination limits.** Section 8.1, not in force, proposes one MCP tool per area whose `op` is the operation name |
| nabom-log (L): `docs/architecture/architecture.md` §3.3, §4.2, §5.1; `docs/architecture/adr/0003-one-declaration-three-surfaces.md`; `tools/arch-check/rules-routes.ts`; `docs/api/operations.json` | Yes | The first service built on the rules, and the record of the owner's words of 2026-11-25: "아니 :query 는 안쓰고. QUERY http method 로 하는게 맞지?", "쿼리 body 는 mongodb 규격인거 알지?", "내가 저거 콜론 쓰지말라고 했던거 같은데. kino 는 이전에 만든거라 그렇지만". One declaration per port is folded into HTTP, the CLI (`nabom plan-item move <id>`, a singular noun declared per collection) and MCP (`{op: "plan-items.move", args}`). Its generated list has 84 routes: 19 `GET`, 16 `QUERY`, 38 `POST`, 5 `PATCH`, 6 `DELETE`. The rule `routes-follow-url-rules` checks that list: a read is `GET` or `QUERY`, a write `POST`, `PATCH` or `DELETE`; `/v1/`; no colon; plural kebab-case collections. Writes carry `Idempotency-Key`. A list's `data` is `{items, nextCursor?}`. Its status comes from a table per code, because atip/1 gave none |
| kino `analysis/TECH-STACK.md` §4.1 to 4.1.3 and `analysis/DECISIONS.md` (L) | Yes; the decisions file is under `analysis/`, not at the root | `POST /v1/{collection}:query`, `:summarize`, `POST /v1/operations/<name>`. **Superseded**: by the owner's words above it is the earlier form. Its query object and its per-collection registry are what the house rules kept |
| oqa `packages/contract/src/query.ts`, `query-collections.ts`, `apps/oqa/src/cli/commands/fields.ts` (L) | Yes | The same operators; a bare value is `$eq`; `--filter`, `--sort` (`-startedAt,runId`), `--limit`, `--cursor`, and also `--offset` and `--fields`; on the wire `GET /v1/runs?filter=…`, which the house rules record as differing from rule 1.6. The registry is published under `data["x-oqa"].query` of `oqa schema` |
| Team memory `MEM-VIV-2611-0213-8` (L) | Yes, status `decided` | "Reads take a Mongo-style JSON query; conditions are CEL expressions": eleven comparison and three logical operators, a sort, a keyset page; conditions and policies as CEL |
| pelago `docs/atip-pilot-findings.md` (L) | Yes | 26 findings from the second implementation of today's HTTP binding, all answered in the spec. None is about the method, the status table or the body format |
| pelago's HTTP design notes (L) | In history and in team storage only | The retired plan (`docs/plans/first-strand.md` at `ba88f5c`, removed by `34511be`) and the design page `K6a-surfaces-and-standing-alone.md`: `/v1`, the house URL rules by name, RFC 9457, an `Idempotency-Key` header, OpenAPI 3.2.1 |
| forca (L): `forca --help`, `forca schema --json` (308 commands, `atip/1` 1.6) | Yes | Three-word commands (`area noun verb`); reads take flat options; no `where` anywhere. CEL appears once: `planet subscription create --filter`, "a CEL expression over the event". A rate limit is `PLANET_RATE_UNAVAILABLE`, and `memory` puts the delay in `meta.x-forca.retryAfter` |

Three things follow.

1. **The house URL rules are the house's source for a URL, and kino is not.** They are one input here, with the
   uniformity of the three surfaces and the standards (section 4, opening); the owner asked for an improved version,
   not for the rules as written.
2. **Their section 7 is the gap.** No house document maps atip's envelope, conditions and errors to HTTP. nabom-log
   had to write its own status table per code. Sections 4.5 and 4.6 are that mapping, once, for every tool.
3. **Tools already carry in `x-` members what the core lacks**: oqa's query registry and forca's retry delay.
   Sections 5 and 4.5 give both a core member.

### 3.2. oRPC: what it does, and what atip takes

oRPC is a TypeScript library that serves one router as an RPC protocol, as an OpenAPI-described HTTP API and as MCP
tools (V S13). The documentation at `orpc.unnoq.com` now redirects to `orpc.dev` and describes version 2, in beta;
the stable line is 1.17.3 (2026-12-01), documented at `v1.orpc.dev` (V S13).

| Aspect | What oRPC does (V S13) | atip |
|---|---|---|
| Two HTTP forms | An **RPC protocol** (`/rpc/planet/create`; the path is the router path; the body is its own serialised form `{json, meta}` that keeps `Date`, `BigInt`, files) and an **OpenAPI handler** (plain JSON, routes chosen per procedure) | **Leave** the split: atip has one HTTP form, plain JSON. Today's atip routes are oRPC's RPC routes; the proposed ones are what its OpenAPI handler serves when every procedure is given a route |
| Method and path | Default `POST` on the router path. A procedure overrides with `.route({method, path})` (version 1) or `.meta(openapi({method, path}))` (version 2) | **Leave** the choice per procedure. The house rules say that method and path "are not chosen per route" (L): they follow from the name and the effect |
| Input split | `compact`: path parameters are merged with the query string (for `GET`) or the body (other methods) into **one input object**. `detailed`: the input is `{params, query, headers, body}` | **Take** `compact`: an operation sees one input document, and the binding takes its members from the path, the URL and the body (4.3). **Leave** `detailed` |
| `GET` with structured input | Bracket notation (`filter[status]=active`, `tags[]=a`), which cannot express an empty object or array, a root array, or tell a string from a number | **Leave**. The house rules say that no JSON travels as text in a URL; a read with conditions is a `QUERY` |
| `QUERY` | The RPC handler takes it when `allowMethods` lists it; the OpenAPI generator needs 3.2 for a `QUERY` procedure and throws for an older version | Confirms 4.11 |
| Errors | `ORPCError` with `code`, `message`, `data`; typed per procedure with `.errors`. Status from `COMMON_ERROR_STATUSES`, 23 codes named after HTTP statuses (`BAD_REQUEST` 400, `UNPROCESSABLE_CONTENT` 422, `TOO_MANY_REQUESTS` 429, …); an unknown code is 400. Body is its own JSON; `errorResponseContentType: 'application/problem+json'` changes only the media type | **Take** declared errors per operation (atip has them). **Leave** codes named after statuses: an atip code names a subject and a condition, and the status follows from the condition |
| Streams | An async generator served as SSE; events may carry `id` and `retry`; `lastEventId` resumes; the end of the stream is an oRPC-only event that `EventSource` does not understand | **Take** nothing new: atip's `end` item is the same idea. **Leave** resumption (MCP removed it too, V S14 changelog) |
| Contract-first | `oc.input().output().errors()` with no handler; `implement(contract)` type-checks the server; a client needs the contract only | atip's catalog is the same idea at run time. **Take** it as it is in the TypeScript adapter (D47) |
| OpenAPI | Generated from the router or the contract; 3.2 by default in version 2, 3.1.1 in version 1; `operationId` is the router path joined by `.` | **Take**: derived, never written; 3.2; the operation id as `operationId` |
| MCP | One tool per procedure, named by the router path joined by `_`; `readOnlyHint` for `GET`, `HEAD` and `QUERY`, `idempotentHint` for `PUT` and `DELETE`; errors as tool execution errors with the error JSON as text; an output schema only when every result matches it | **Leave** one tool per procedure (D50). **Take** the last rule: it is why atip's `outputSchema` is the envelope (6.6) |

## 4. The HTTP binding: one declaration, folded

### The tension

| | A resource-oriented URL | An operation-oriented form |
|---|---|---|
| Shape | A collection, five standard operations, the item's id in the path, the method says what happens | One name and one input document; the route is the name |
| Good for | HTTP tooling and people: a `GET` that every cache, browser and link can use; a URL per item; statuses that mean what RFC 9110 says of a resource | An agent: the same name and the same document on the CLI, on HTTP and in MCP; a `next` step runs anywhere |
| Costs | Each surface tends to grow its own form: an id that is a path segment here and an argument there, verbs that differ (`show` on a command line, `GET` on HTTP), a cursor in the body on one surface and in `meta` on another | HTTP is used as a tunnel: nothing has a URL, nothing is a `GET`, and the house URL rules are not met |

### Three designs against the four inputs

| Input | (a) The house rules as written | (b) `atip/2` as it is, with `QUERY` for reads | (c) One declaration, folded |
|---|---|---|---|
| **The house URL rules and the owner's words** (no colon, `QUERY` for reads, a Mongo-style body) | Met, by definition | No colon, `QUERY`, and the body can be Mongo-style. Not met: collections, the five standard operations, `GET` for a list or an item, the id in the path, `/v1` | Met in shape: the routes and methods are the house's. Seven lines of the document change (4.14) |
| **One interface on the CLI, MCP and HTTP** | Not given. The rules are about HTTP. As written they put the next cursor in the answer on HTTP and MCP and in `meta.page` on the CLI (their 3.7), name the collection in the plural and the CLI noun in the singular (3.6), give MCP one tool per operation (3.5, against D50), and say nothing of where `fields`, `commit` and `planDigest` travel. nabom-log, which applies them, had to write `next` as `{method, path, body}`: a step that runs on HTTP only (L) | The best of the three. One name, one document; a step renders from the name and the effect | One name and one document on every surface. HTTP places the document's members in the path, the URL, a header and the body, and puts them back before validating. The price: rendering a step for HTTP needs the catalog's tree, not the name alone |
| **The global standards** | The methods are true. The statuses, the error body and the envelope are left open (their section 7), so nabom-log wrote a status table per code (L). A `DELETE` that only previews has no rule | Conformant: `QUERY` and `POST` are the two methods for "process this content" (V S1 §2; S2 §9.3.3). It gives up what HTTP offers a resource: a cacheable `GET`, `201` with `Location`, a `404` or `410` that is true of the URL | The methods of (a), and the gap filled: 4.5 to 4.11 |
| **What atip has and proved** | The envelope, steps, effects and preview and commit have no place in it | Proved by two adapters and the pelago pilot, as `POST` | The envelope, steps, effects, control arguments and the derived surfaces stay. The name's grammar and the HTTP fold change, and both adapters and the pilot prove them again (10) |

**Recommended: (c).** (a) is an HTTP rule and leaves each surface to drift; (b) is uniform and ignores the form the
owner approved for URLs and what HTTP gives a resource. (c) keeps the one thing atip cannot give up, one name and
one input document everywhere, and lets the HTTP rendering be the resource shape.

**Where a resource form would split the surfaces, and what is chosen.**

| Point | How the surfaces could diverge | The choice |
|---|---|---|
| The operation's identity | A route on HTTP, words on the CLI, a tool name in MCP | One string, `members.tag`, on every surface. The HTTP path and the CLI words are its two parts, unchanged: `/v1/members/…/tag`, `acme members tag` (4.1) |
| The verb set | Five on HTTP; `show` or `rm` by a command line's habit | The same five standard verbs everywhere. The CLI says `get` and `delete` |
| The item's id | A path segment on HTTP only | One reserved argument, `id`, in the input document. HTTP places it in the path, the CLI takes it as the operand, MCP leaves it in `arguments`. `error.field` is `"/id"` on all three |
| `limit`, `cursor` and the other controls | URL parameters on HTTP, body members elsewhere | They are atip's control arguments on every surface: URL parameters on HTTP, flags on the CLI, members of `arguments` in MCP (4.3) |
| `GET` or `QUERY` | Two methods for one list | One operation; the method follows from whether the request has a body, by a fixed rule (4.2) |
| A list's answer | `{items, nextCursor}` on HTTP, `meta.page` on the CLI | One envelope: `data.items` and `meta.page` (4.4) |
| The next step | A method, a path and a body | `{operation, arguments}`, rendered to each surface from the catalog (4.13) |
| A destructive act | `DELETE` deletes at once on HTTP; a preview first elsewhere | One exchange everywhere: a preview, then a commit with the digest (4.9) |

### 4.1. One declaration: the operation's name

The house rules name an operation `{collection}.{verb}` and say that every surface offers the same operations (L,
05 §3). atip/2 names it by words joined by `_`, so that the id would be a valid MCP tool name (D49). D50 made the id
an argument of an umbrella tool, so that reason is gone. **The core takes the house name.**

**Rule (replaces `spec/core.md` 4.1.1 and 4.1.2).**

```abnf
operation  = [ collection "." ] verb       ; at most 64 characters
collection = word                          ; a plural noun
verb       = word
word       = lower *( lower / DIGIT ) *( "-" 1*( lower / DIGIT ) )
```

- A **collection** is a plural kebab-case noun that names something the tool stores and can list (`members`,
  `plan-items`). The catalog declares each collection once: its name, its item's schema and, when it is queried,
  its query registry (5.4). A collection may declare one `parent` collection, and may be a singleton of its parent.
- A **verb** is one of the five **standard verbs** or an **action**. An action is used only when none of the five
  fits (L, 05 §1.7).
- A **root operation** has no collection: `schema`, `whoami`. It never invents a collection to hang from (L, 05
  §1.10).
- An item of a collection has the string member `id`. An operation on one item takes the reserved argument `id`.
  An operation of a collection that has a parent also takes the reserved argument `parent`, the parent's item.

The five standard verbs are **core concepts**, with a fixed meaning and a fixed shape on every binding. This is what
lets "a caller who knows a collection's name" call them "without reading anything else" (L, 05 §1.4), and it holds
on the CLI and MCP only if the core fixes it.

| Verb | On | Effect | Arguments | `data` |
|---|---|---|---|---|
| `list` | the collection | `read` | `limit`, `cursor`, `all`, `fields`; `where`, `sort`, `include` when the collection declares a query registry | `{items: [<item>, …]}`, with `meta.page` (4.4) |
| `get` | one item | `read` | `id`; `fields`; `include` when declared | the item |
| `create` | the collection | `write` | the members of a new item | the created item |
| `update` | one item | `write` or `destructive` | `id`; the members to change | the item after the change |
| `delete` | one item | `write` or `destructive` | `id`, and nothing else but control arguments | the tool's report; for a `destructive` delete, the preview and then the commit report |

An action declares `on: "collection"` or `on: "item"` and its `effect`. A collection need not have all five verbs,
and an operation that is not implemented is not declared.

**What each surface derives.**

| Surface | From `members.tag` (an action on an item, `write`) | Rule |
|---|---|---|
| HTTP | `POST /v1/members/{id}/tag` | 4.2 |
| CLI | `acme members tag <ID>` | The words are the collection and the verb, as they are; a root operation is one word. The item's `id` is the operand. The house rules let forca keep a singular noun (`handoff list` for `handoffs.list`, L, 05 §3.6); that is a second spelling of one name, and it is not kept (11, decision 2) |
| MCP | `{"operation": "members.tag", "arguments": {"id": …}}` through `write` | The id as it is. MCP allows a dot in a name (V S14 tools), and here it is not a tool name |
| OpenAPI | `operationId: "members.tag"` | — |

| Rejected | Why |
|---|---|
| Keep `member_list` and derive the house route by a table per operation | Two names for one operation, and a choice per route, which the house rules forbid |
| Keep ids of any depth (`billing_invoice_send`, forca's three words) | The house name has one collection and one verb. A word that is no stored collection is not a path segment (L, 05 §1.2). forca's area word becomes part of a collection's name when forca moves to `atip/2` (10) |
| The five verbs as a mapping `kind` in the HTTP binding only | The CLI and MCP would not know that `members.list` answers `{items}` or that `get` takes `id`. The house rule's promise is about every surface |

### 4.2. Route and method

**Rule.** The route follows from the operation's name, and the method from its verb and its effect. Nothing is
chosen per route (L, 05 §3.4).

| Operation | Method and route |
|---|---|
| `c.list` | `GET /v1/c`; with conditions `QUERY /v1/c` and the conditions as the body |
| `c.get` | `GET /v1/c/{id}` |
| `c.create` | `POST /v1/c` |
| `c.update` | `PATCH /v1/c/{id}` |
| `c.delete` | `DELETE /v1/c/{id}` |
| An action, `read` | `GET` or `QUERY` on `/v1/c/{verb}` (on the collection) or `/v1/c/{id}/{verb}` (on an item) |
| An action, `write` or `destructive` | `POST` on the same paths |
| A root operation | `/v1/{verb}`: `GET` or `QUERY` for a `read`, `POST` otherwise |
| A collection with a parent | `/v1/{parent}/{parent's id}/c…`; a singleton has no id segment |

**`GET` or `QUERY`, by the request.** A read is a `GET` when, after the path and the URL parameters of 4.3 are
taken out, no argument is left, and a `QUERY` with those arguments as its JSON body otherwise. This is the house
rule for a list (1.5, 1.6: "the same list, asked with QUERY") and for a read action (1.8: "a `QUERY` when it takes a
body and a `GET` when it takes none"), read per request. A read route therefore offers `GET` unless the operation
has a required body argument, and `QUERY` unless it has no body argument at all; `HEAD` goes wherever `GET` does. A
`QUERY` whose body is `{}` is answered as the `GET`.

**The version segment.** `/v1` is the first segment (L, 05 §1.1). It is the version of the **tool's surface**, not
of the contract: the catalog tree declares it (`surface: "v1"`), the contract version stays in `meta.contract` and
`meta.contractVersion` on every answer, and `spec/binding-http.md` 2.1.1 ("the contract version MUST NOT appear as a
URL segment") stands as written. A tool's surface rarely gets a second version: a change of meaning is a new
operation name and a clean cutover (`spec/core.md` 13.3). A deployment may still serve the tool under a prefix
(`https://api.example/acme/v1/…`).

**Against RFC 9110.**

| Method | The standard says | Holds because |
|---|---|---|
| `GET` | Safe; a representation of the target resource (V S2 §9.2.1, §15.3.1) | A `read` makes no change the caller asked for (`spec/core.md` 7.1); a list or an item is the target's representation |
| `QUERY` | Safe and idempotent; "ask the target resource to perform a query operation within the scope of that target resource"; the query is the content; the URL's query part "takes part in identifying the resource" (V S1 §2) | The same read with conditions. `?limit=&cursor=` on a `QUERY` is within the RFC |
| `POST` | "process the representation enclosed in the request according to the resource's own specific semantics" (V S2 §9.3.3) | A create on a collection, and an action |
| `PATCH` | A partial change of the target resource (R, RFC 5789) | `update` sends the members to change |
| `DELETE` | "remove the association between the target resource and its current functionality"; idempotent (V S2 §9.3.5, §9.2.2) | `delete` on the item's own URL. A `delete` is never of the idempotency class `appends` |
| `PUT` | Replace the target's state with the enclosed representation (V S2 §9.3.4) | Not used: the house rules have no replace, and no atip operation sends a whole item to overwrite one |

The idempotency class is not expressed by the method. HTTP knows two classes (idempotent or not), atip four; the
catalog states them, and a keyed call is 4.7.

**The same five operations of `acme`.**

| Today | Name | HTTP | CLI |
|---|---|---|---|
| `member_list` | `members.list` | `GET /v1/members?limit=50`; with conditions `QUERY /v1/members?limit=50` | `acme members list` |
| `member_show` | `members.get` | `GET /v1/members/{id}` | `acme members get <ID>` |
| `member_tag` | `members.tag` | `POST /v1/members/{id}/tag` | `acme members tag <ID> --tag oncall` |
| `member_purge` | `members.purge` | `POST /v1/members/purge` (a preview), then `POST /v1/members/purge?commit=true&planDigest=sha256:…` | `acme members purge --before 2020-01-01` |
| `deploy_start` | `deploys.create` | `POST /v1/deploys`, answered `202` with `Location: /v1/deploys/{id}` | `acme deploys create` |

**Resolving a request.** A fixed segment wins over an id: `GET /v1/members/purge` names the action, so an item's id
never equals a verb of its collection or the name of a collection under it. A path that names no operation is
`404`, `OPERATION_NOT_FOUND`. A path that does, asked with a method no operation there takes, is `405` with `Allow`,
which is required (V S2 §15.5.6).

| Rejected | Why |
|---|---|
| `POST {base}/<words>` for everything (D49), or `QUERY` and `POST` on those routes: design (b) | Weighed in the opening of this section. It keeps a step renderable from the name alone and no id in a URL; it gives up the house's URL form and what HTTP gives a resource |
| kino's colon and `/v1/operations/<name>` | Superseded by the owner's words (3.1) |
| A `GET` form beside `QUERY` for a list with conditions | The house rules allow it only if a stack in use does not carry `QUERY`, and every one checked does (L, 05 §5, §1.6) |
| The contract version in the URL (`/atip2/…`) | It is in `meta` on every answer; a second carrier could disagree |

### 4.3. Where each argument travels

An operation takes one input document on every binding (`spec/core.md` 4.2). The HTTP binding takes its members
from four places and puts them back into one document before anything is validated. This is the house rule 3.7 ("an
argument has one name on every surface; where it travels differs") and oRPC's compact input (3.2).

| Argument | HTTP | CLI | MCP |
|---|---|---|---|
| The item's `id`, and a parent's item | A path segment, percent-encoded | The operand; a parent's item is an option | `arguments.id` |
| The six **control arguments**: `limit`, `cursor`, `all`, `fields`, `commit`, `planDigest` | URL parameters, one value each; `fields` as the comma list the CLI takes | Flags only, never in `--input` | `arguments` |
| `idempotencyKey` | The `Idempotency-Key` header (4.7) | `--idempotency-key` | `arguments` |
| The credential | `Authorization` | The tool's own login | The transport |
| Everything else: `where`, `sort`, `include`, and the operation's own arguments | The JSON body | Options, or the `--input` document | `arguments` |

**Control arguments are the URL parameters.** The house rules put `limit` and `cursor` in the URL and never in a
body, because they "say which part of the answer is wanted, not what is asked", and they cite atip for it (L, 05
§1.6). That is atip's own idea of a control argument: it selects a view or authorises a commit, a cursor is never
bound to it, and on the CLI it is a flag and never a member of `--input` (`spec/core.md` 4.3.2). The house rules
name two of the six. This proposal extends the rule to all six, for one reason each:

- `all` and `fields` select a view, as `limit` does. A `get` could not take `fields` otherwise without becoming a
  `QUERY`.
- `commit` and `planDigest` must not be in a body, because a `DELETE` has none: "content received in a DELETE
  request has no generally defined semantics", and a client "SHOULD NOT generate content" in one (V S2 §9.3.5).

The house document's rule 1.5 would say so (4.14).

**Rules of the request.**

| Part | Rule | Ground |
|---|---|---|
| Body | `QUERY`, `POST` and `PATCH` carry a JSON object with `Content-Type: application/json`; `POST` and `PATCH` send `{}` when nothing is left for the body. `GET` and `DELETE` carry none | "Servers MUST fail the request if the Content-Type request field is missing or is inconsistent with the request content" (V S1 §2); content in a `GET` or a `DELETE` has no defined semantics (V S2 §9.3.1, §9.3.5) |
| No media type on a request with a body | `400`, `INPUT_INVALID`, reason `SYNTAX` | "needs to fail with a 4xx status code such as 400" (V S1 §2.1) |
| Another media type | `415`, with `Accept-Query: application/json` on a `QUERY` route, else `Accept: application/json` | V S1 §2.1; V S2 §15.5.16 |
| Not JSON, or not an object | `400`, reasons `NOT_JSON`, `NOT_OBJECT` | Content inconsistent with its media type is a 400 (V S1 §2.1) |
| A URL parameter that is not a control argument of the operation, or given twice | `400`, reason `SYNTAX` | No JSON and no other argument travels as text in a URL (L, 05 §1.8) |
| A control argument, `id` or `idempotencyKey` inside the body | `422`, `INPUT_INVALID`, reason `UNKNOWN_ARGUMENT`: the body's schema does not have it | One place per argument |
| `Accept` | Not negotiated. The answer is `application/json`, `application/problem+json` or `text/event-stream` whatever `Accept` says | A server may "disregard the header field" (V S2 §12.5.1); a problem object may be sent to a client that did not list it (V S4 §3) |
| `Accept-Query` | `Accept-Query: application/json` on every answer of a route that takes `QUERY` | It signals "support for the QUERY method while identifying the specific query format media type(s)" and applies to the path (V S1 §3). It is a Structured Field List (V S1 §3; S6) |
| `OPTIONS` | An ordinary request in the order of Table T10: `204` with `Allow`, and `Accept-Query` where `QUERY` is taken | V S2 §9.3.7; RFC 10008 names it for discovering `QUERY` (V S1 A.2). A browser's CORS preflight is the deployment's edge to answer: `QUERY` always needs one (V S1 §4) |

`spec/core.md` 14.3 changes with this: an item's id, a cursor and a plan digest now appear in a URL, and so in an
access log. None of them is a secret, and a secret is never an id. A condition's values stay in the body, which is
RFC 10008's own reason for the method (V S1 §1, §4).

**Rendering a step** `{operation, arguments}` to a request needs the catalog's tree, which says for each operation
its effect and, for an action, whether it is on an item. Section 4.13 gives the rule for all three surfaces. This
is the cost of design (c): today a step renders from the id alone. A caller that renders the method wrongly learns
the right ones from `Allow` on the `405`.

### 4.4. A list's answer, and a read with conditions

The house rules say that a list answers `{items, nextCursor}`, and take both names from atip (L, 05 §1.5: "atip 6.9
for the names"). Their section 7 leaves the envelope open, and their table 3.7 already gives the next page as
`meta.page.nextCursor` on the CLI. nabom-log, lacking a rule, answers `data: {items, nextCursor?}` over HTTP and MCP
and `meta.page.nextCursor` on the CLI (L).

**Rule.** On every binding a `list` answers the envelope with `data: {"items": […]}` and `meta.page:
{returned, nextCursor?, total?}`. The cursor is in `meta.page` and nowhere else; `meta.next` holds the next-page
step. `nextCursor` is present exactly when more items follow, as the house rule says.

| Rejected | Why |
|---|---|
| `data: {items, nextCursor}` on HTTP and MCP, `meta.page` on the CLI (nabom-log) | Two answers to one request: parity (`spec/core.md` 3.5) is an equality of envelopes |
| `nextCursor` in both places | One fact with two carriers, which can disagree; `spec/core.md` 8.1.1 already says that `meta.page` wins |
| A bare `{items, nextCursor}` with no envelope on HTTP | `meta.next`, warnings and the contract version would have no place; the house section 7 does not ask for it |

A list with conditions is the same list, asked with `QUERY`; the conditions are the reserved arguments of section
5:

```http
QUERY /v1/members?limit=50 HTTP/1.1
Content-Type: application/json

{"where":{"role":{"$in":["lead","core"]},"joinedAt":{"$gte":"2026-10-01T00:00:00Z"}},"sort":["-joinedAt"]}
```

A list answered to a `GET` whose `meta.page` has a `nextCursor` also carries `Link: <the same URL with that
cursor>; rel="next"`. A list answered to a `QUERY` never does: a link is followed with a `GET` and would lose the
conditions (V S7 §3; P1).

### 4.5. Status: every condition against RFC 9110

`ok` is `true` exactly when the status is 2xx. A status follows from the verb, from the failure's condition, from
the registry's `verdict` member for a `FAILED` code, or from the framing step that answered (Table T10). It is never
chosen at a call site, and `error.refused` stays the only statement of whether anything changed. This is the table
the house rules' section 7 lacks, so that no service writes its own.

| Outcome or condition | `refused` | Today | Proposed | Ground in RFC 9110 and the note that goes into the spec |
|---|---|---|---|---|
| Success | — | 200 | 200 | For `GET`, a representation of the target; for `POST`, "the status of, or results obtained from, the action"; for `DELETE`, "the status of the action" (V S2 §15.3.1); for `QUERY`, "the results of that processing" (V S1 §2) |
| A `create` that made its item | — | 200 | **201** | A `POST` that created a resource "SHOULD send a 201 (Created) response containing a Location header field" (V S2 §9.3.3). `Location` is `/v1/c/{data.id}` |
| A preview of a `destructive` operation; a `dryRun` | — | 200 | **202** | Nothing was changed, by design. A `DELETE` that answers 200 says "the action has been enacted"; one that answers 202 says "the action will likely succeed but has not yet been enacted" (V S2 §9.3.5), and 202 in general that the request "might or might not eventually be acted upon" (V S2 §15.3.3). One rule for `DELETE`, `PATCH` and `POST` |
| Accepted work | — | 202 | 202 | The representation "ought to … point to (or embed) a status monitor" (V S2 §15.3.3). That is `meta.work` and `meta.next[0]` |
| `schema` or a guide, unchanged | — | — | **304** | A conditional read (4.10) |
| Framing: no operation takes this method on this path | `true` | 405 | 405 | `Allow` is required (V S2 §15.5.6) |
| Framing: no media type; a stray URL parameter; not JSON; not an object | `true` | 400 | 400 | "malformed request syntax, invalid request message framing" (V S2 §15.5.1) |
| Framing: another media type | `true` | 415 | 415 | V S2 §15.5.16 |
| Framing: the body is over `input.maxBytes` | `true` | 413 | 413 | V S2 §15.5.14 |
| `INVALID`: an input document that fails `Input`, a constraint, a domain or a validator; `CURSOR_INVALID`; a tool's `…_INVALID` | `true` | 400 | **422** | "the syntax of the request content is correct, but it was unable to process the contained instructions" (V S2 §15.5.21). RFC 10008 names 422 for a well-formed query that cannot be processed (V S1 §2.1). nabom-log answers a bad query 422 already (L). After this, 400 means the frame and 422 a value |
| `REQUIRED` (not the two below) | `true` | 400 | 400 | Something the caller must supply or set up first. No status says this more exactly: 428 means something else (below), and 409 would read as a conflict. 400 is never false: "something that is perceived to be a client error" (V S2 §15.5.1). gRPC's mapping does the same for `FAILED_PRECONDITION` (V S16) |
| `OPERATION_REQUIRED` | `true` | 400 | 400 | On HTTP only the bare `/v1` |
| `AUTHENTICATION_REQUIRED` | `true` | 401 | 401 | With `WWW-Authenticate`, which is required (V S2 §15.5.2) |
| `DENIED` | `true` | 403 | 403 | "understood the request but refuses to fulfill it" (V S2 §15.5.4) |
| `NOT_FOUND` | `true` | 404 | 404 | With the id in the path, a missing item is now the letter of §15.5.5: no current representation for the target resource. For an object named in the body it stays practice, which gRPC's mapping shares (V S16) |
| `EXISTS`, `CONFLICT` | `true` | 409 | 409 | "a conflict with the current state of the target resource … the user might be able to resolve the conflict and resubmit" (V S2 §15.5.10) |
| `STALE` (`PLAN_STALE`) | `true` | 409 | 409 | The same sentence. **412 is not used**: it is for "conditions given in the request header fields" (V S2 §15.5.13), and the digest is no header (4.9) |
| `EXPIRED`, when `error.field` is `"/id"` | `true` | 409 | **410** | The item the path names lapsed: "access to the target resource is no longer available … and this condition is likely to be permanent" (V S2 §15.5.11) |
| `EXPIRED`, otherwise | `true` | 409 | 409 | What lapsed is a lease or a key the request carried, not the target. 410 would tell a client to drop a URL that still works |
| A precondition is required | — | — | **428 is not used** | 428 means "the origin server requires the request to be conditional", that is, to carry a conditional header (V S5 §3). No atip request is conditional in that sense. A `commit` without `planDigest` is a constraint failure: 422 |
| `TOO_LARGE` | `true` | 413 | 413 | A tool's `…_TOO_LARGE` is nearly always about what was sent. A `where` beyond its limits is `INPUT_TOO_LARGE`, reason `TOO_COMPLEX` (5.4) |
| **`LIMITED`** (new condition): a rate, a quota, a concurrency allowance | `true` | 503, as `UNAVAILABLE` | **429** | "the user has sent too many requests in a given amount of time" (V S5 §4). `Retry-After` from `error.retryAfter`. A 429 "MUST NOT be stored by a cache" (V S5 §4) |
| `UNAVAILABLE` | `true` | 503 | 503 | "currently unable to handle the request due to a temporary overload or scheduled maintenance" (V S2 §15.6.4), and a dependency that is down. `Retry-After` from `error.retryAfter` |
| `UNSUPPORTED` | `true` | 501 | 501 | "does not support the functionality required to fulfill the request" (V S2 §15.6.2); gRPC maps `UNIMPLEMENTED` the same way (V S16). It is a 5xx for a refusal, so `error.refused` is what a caller reads |
| `CORRUPT` | `true` | 500 | 500 | State the tool keeps is damaged: the server's error |
| `FAILED` whose code is registered `verdict: true`; `UNVERIFIABLE` | `false` | 500 | **422** | The operation ran to its end and the answer is negative: a check found problems, the work a monitor waited for failed. No status says exactly this. A 5xx would be false (the server did not err), and a 2xx would let a script that reads only the status take a failed gate for a pass. 422 is what RFC 9110 offers for a request that is understood and whose subject does not pass, and what current practice uses for it |
| `FAILED` (other), `INCOMPLETE`, `INTERNAL` | `false` | 500 | 500 | The work broke or stopped part-way: "an unexpected condition that prevented it from fulfilling the request" (V S2 §15.6.1). It must stay visible as a server error |
| `TIMEOUT` | `false` | 504 | 504 | The letter of §15.6.5 speaks of a gateway. The server did wait on work elsewhere and got no timely answer, a repeat is right, and gRPC maps `DEADLINE_EXCEEDED` to 504 (V S16). 408 is about receiving the request and does not fit |

**Why `verdict`.** `acme`'s own registry holds both kinds under one condition: `BUILD_FAILED` ("a build step failed
after the build started") and `LINT_FAILED` ("the lint ran and found problems") (L,
`examples/core/schema-errors-acme.json`). forca's has `BACKEND_FAILED` beside `CHECK_FAILED` (L). One status for the
condition is wrong for one of each pair. The registry already fixes `refused` and `retryable` per code; `verdict` is
a third fixed fact, and Smithy registers the same kind of fact per error as its client or server fault (R). A tool
that wants a verdict to be an HTTP 200 reports it in `data` with `ok: true`, as `spec/core.md` 6.2.2 already allows;
that sentence stays.

**Headers that follow from the envelope and the catalog (P2).**

| Header | When | From |
|---|---|---|
| `Retry-After: <seconds>` | 429, 503, 504, when `error.retryAfter` is present | `error.retryAfter`, a new member: a non-negative integer of seconds, the `delay-seconds` form of the header (V S2 §10.2.3). It is in the envelope because the CLI and MCP have no header; forca carries it in `meta.x-forca.retryAfter` today (L) |
| `Location` | 201; 202 for accepted work (4.8) | `data.id`; the monitor step |
| `Link: …; rel="next"` | A list answered to a `GET` (4.4) | `meta.page.nextCursor` |
| `RateLimit`, `RateLimit-Policy` | A deployment MAY send them | draft-ietf-httpapi-ratelimit-headers-12, an active working-group draft of 2026-11-20, not an RFC (V S11). atip maps nothing to them. When both are sent, `Retry-After` takes precedence (V S11 §7). The draft's problem types (`…#quota-exceeded`) are not used: the type is the code's (4.6) |
| `WWW-Authenticate`, `Allow`, `Accept-Query`, `Accept` | As 4.3 and today | — |
| `Cache-Control` | Every answer (4.10) | — |

### 4.6. The failure body: a problem details object that carries the envelope

The house rules leave error bodies open (L, 05 §7). pelago's design chose RFC 9457 for them (L, K6a B4).

**Rule.** A failure (`ok: false`, a 4xx or 5xx status) is answered with `Content-Type: application/problem+json`.
The body is the failure envelope with four members of RFC 9457 added at the top. A success is `application/json` and
the success envelope, as today.

| Member | Value | Rule |
|---|---|---|
| `type` | The address of the code's registry entry on this deployment: `/v1/schema/errors/<CODE>` | A URI reference. The deployment serves it: `GET` there answers what `schema` with `{"error": "<CODE>"}` answers. It is that query's equivalent resource in RFC 10008's sense, to which a server may assign a URI (V S1 §2.2, §2.4). The path is free: `schema` is a reserved name |
| `title` | The registry entry's `meaning` | "SHOULD NOT change from occurrence to occurrence" (V S4 §3.1.3) |
| `status` | The status code | It MUST equal the response's (V S4 §3.1.2) |
| `detail` | `error.message` | Specific to the occurrence (V S4 §3.1.4). The two are equal |
| `instance` | Optional: a URI the deployment gives the occurrence | V S4 §3.1.5 |
| `ok`, `error`, `data`, `meta` | The envelope, unchanged | Extension members: a problem type "MAY extend the problem details object with additional members", and a client "MUST ignore" those it does not know (V S4 §3.2) |

An exchange: today's `report-failure-acme-member_show-not-found` of `examples/http/refusals.json`, under the
proposed rules (the operation is `members.get` and its argument is `id`).

```http
GET /v1/members/41 HTTP/1.1
Authorization: Bearer example-token
```

```http
HTTP/1.1 404 Not Found
Content-Type: application/problem+json
Cache-Control: no-store

{"type":"/v1/schema/errors/MEMBER_NOT_FOUND","title":"No member has this number","status":404,"detail":"no member has number 41","ok":false,"error":{"code":"MEMBER_NOT_FOUND","reason":"NEVER_EXISTED","message":"no member has number 41","retryable":false,"refused":true,"field":"/id","hint":{"text":"list the members","operation":"members.list","arguments":{}}},"meta":{"operation":"members.get","contract":"atip/2","contractVersion":"2.0","schemaVersion":"1.0","tool":"acme","toolVersion":"1.0.0"}}
```

**One error vocabulary.** The `error` object is the same object on the CLI, on HTTP and in MCP's `structuredContent`.
An atip caller reads `ok`, `error.code`, `error.refused` and `meta.next` on every binding and never reads `type` or
`title`. A client that knows only RFC 9457 reads `type`, `title`, `status` and `detail` and ignores the rest. Parity
(`spec/core.md` 3.5) stays an equality of envelopes: the four added members are framing, as the status is.
`error.field` is a pointer into the input document, so it reads `"/id"` whether the id came in a path, as an operand
or in `arguments`.

**Several problems.** RFC 9457 recommends that the most relevant problem be the one represented, and shows an
extension array for several occurrences of one type (V S4 §3). atip already has that shape: `error` is the first
problem and `error.details` lists them all, each with its `field` pointer.

| Rejected | Why |
|---|---|
| Keep the envelope as `application/json` (D49) | Generic HTTP software cannot tell the failure format (P2). RFC 9457 does allow an application to keep "a format that it already defines" (V S4 §4), so today's form breaks no rule; D53 asks for more than that |
| A flat problem object: `code`, `refused`, `retryable`, `field`, `reason`, `hint`, `details`, `meta` as top-level extension members, `message` renamed `detail` | The form pelago's design chose (L, K6a B6.3). It makes two shapes of one error: `error.code` on the CLI and in MCP, `code` on HTTP; `error.message` there, `detail` here. An agent would learn the error twice, and parity would need a mapping rule in place of equality. Nothing a generic client reads is lost by nesting |
| `type: "about:blank"` | It says the problem has no semantics beyond the status code (V S4 §4.2.1). It has |
| `type` as `https://atip.dev/2/errors/<CODE>` | The address does not serve atip's documents today (L, pelago finding 15), and a locator "SHOULD provide human-readable documentation" (V S4 §3.1.1). A tool's own codes would need the tool's own domain |
| A `tag:` URI | Allowed and stable (V S4 §3.1.1), and not resolvable; it needs an authority atip controls |

Two SHOULDs of RFC 9457 are not met, and the reasons are these. An extension member's name "SHOULD be three
characters or longer" (V S4 §4): `ok` has two, and it stays so that one envelope serves three bindings. An absolute
`type` is recommended "when possible", and a relative one should include the full path (V S4 §3.1.1): the type is an
absolute path, because a server behind a proxy does not know its public origin. An atip caller identifies an error by
`error.code` and `meta.tool`, on every deployment.

### 4.7. Idempotency: the `Idempotency-Key` header

**Rule.** On HTTP the reserved argument `idempotencyKey` travels as the request header `Idempotency-Key`, a
Structured Field String (`Idempotency-Key: "8e03978e-40d5-43e8-bc93-6894a57f9324"`), on a `POST`, a `PATCH` or a
`DELETE`. Its semantics are the core's (`spec/core.md` 7.4), unchanged. `error.field` stays `"/idempotencyKey"`. A
read takes no key: `GET` and `QUERY` are idempotent already.

**Status of the source.** draft-ietf-httpapi-idempotency-key-header-09: an active working-group draft of the IETF
httpapi group, last updated 2026-11-21, intended for the standards track, expiring 2027-05-25; not an RFC (V S10).
It is house practice already: nabom-log requires the header on every write and names this draft, and pelago's design
chose it (L).

| The draft (V S10) | atip |
|---|---|
| The value is an Item Structured Field and MUST be a String (§2.1). A String is printable ASCII, with `"` and `\` escaped (V S6 §3.3.3) | The key's domain `^[!-~]{1,255}$` fits. The header is serialised as a String, so a `"` or a `\` in a key is escaped |
| A key MUST NOT be reused with another payload (§2.2) | `IDEMPOTENCY_KEY_CONFLICT` |
| A resource MAY keep a fingerprint of the payload (§2.4) | atip requires one: the input document without the key |
| A retry after completion SHOULD get "a response consistent with the request being completed" (§2.6) | The first answer, replayed |
| A key reused with another payload SHOULD be answered 422; a retry while the first is outstanding, 409; a missing required key, 400 (§2.7) | `IDEMPOTENCY_KEY_CONFLICT` stays 409, the status of its condition. This departs from a SHOULD of a draft. The core requires no key; a tool that does refuses with a `REQUIRED` code, 400 |

**Why a header (P3).** The key's semantics in the draft are the core's. The core already treats the key as outside
the payload: the fingerprint is "the normalised input document without `idempotencyKey`" (`spec/core.md` 7.4). It is
request metadata, as the credential is, and the credential already travels in `Authorization`.

| Rejected | Why |
|---|---|
| Keep `idempotencyKey` in the body | A `DELETE` has no body (4.3), and the house services already send the header |
| Accept both | Two paths (D46) |

The draft may change before it is published. The cost is then one header mapping; the rule, the code and the
fingerprint are the core's and do not move.

### 4.8. Accepted work: 202 and `Location`; `Prefer` is not read

**Rule.** An `async` operation answers `202 Accepted` with the accepted envelope, as today. When the monitor step of
`meta.next[0]`, taken without `wait` and `timeout`, renders to a `GET`, the answer also carries `Location` with that
URL. With house routes that is the usual case: the work is an item, and its monitor is the item's `get`
(`deploys.create` is monitored by `deploys.get`; `Location: /v1/deploys/dep_7`). `Prefer` is not read.

| Considered | Finding | Decision |
|---|---|---|
| `Location` on the 202 | RFC 9110 defines `Location` for 201 and for 3xx; for other responses "the type of relationship is defined by the combination of request method and status code semantics", and 202 defines none (V S2 §10.2.2, §15.3.3). RFC 7240 shows `202` with `Location` in its example and adds that how the final result is found "is left entirely undefined" (V S9 §4.1) | Sent, as a convention (P5): no reader can draw a false conclusion from it (P1), it is derived from `meta.next[0]` (P2), and clients that poll a `Location` exist. The envelope stays the statement RFC 9110 asks for. A monitor that needs a body has no URL, and then no `Location` is sent |
| `Prefer: respond-async` | A preference the client states and a server may ignore (V S9 §2, §4.1). In atip an operation is `async` by its catalog entry, for every caller | Not read. There is nothing for the preference to select |
| `Prefer: wait=N` | The same kind of hint | Not read. The monitor's `wait` and `timeout` are commands: they change the answer (`…_TIMEOUT`). A preference that may be ignored cannot carry them (P3) |

**The monitor.** With `wait: true`, a work that failed answers the tool's `…_FAILED` code, which a tool registers as
a verdict: 422 where it is 500 today. A cancelled work answers `…_INCOMPLETE`: 500. A wait that ran out: 504. `wait`
and `timeout` are members of a body, so a wait is a `QUERY` on the item.

### 4.9. Preview and commit: control arguments, not `If-Match`

**Rule.** A `destructive` operation asked without `commit` previews and answers `202` (4.5). Asked with
`?commit=true&planDigest=<digest>` it commits and answers `200`, or refuses with `PLAN_STALE`, 409. This holds for a
`DELETE`, a `PATCH` and a `POST` action alike:

```http
DELETE /v1/members/41 HTTP/1.1                                  →  202, the plan and its digest
DELETE /v1/members/41?commit=true&planDigest=sha256:9f2c… HTTP/1.1   →  200, committed
```

`spec/core.md` 7.5.4 stands: nothing but `commit: true` with a matching `planDigest` authorises, and no header
does.

`If-Match` with the plan digest as an entity tag is **not conformant**, and the house routes do not change that:

1. An entity tag validates the selected representation of the **target resource**, and a precondition compares
   against "the current state of validators for the selected representation" (V S2 §13.1). The entity tag of
   `/v1/members/41` is the member's. A plan digest covers every effect of the act, on other rows too, and for an
   action its arguments. A client that sent the item's own entity tag would be refused every time.
2. A precondition is evaluated "just before it would process the request content" (V S2 §13.2.1). A plan that
   depends on a body cannot be recomputed before the body is read.
3. "A cache or intermediary MAY ignore If-Match" (V S2 §13.1.1).

It would also give `DELETE` one way to commit and a `POST` action another. An entity tag on an item with `If-Match`
on its `update` is the standard's answer to a different problem, the lost update. The core has no revision of an
item to derive it from (P2), so it is not proposed.

### 4.10. Caching

A `GET` answer is cacheable by every cache, a `QUERY` answer by a cache whose key "MUST incorporate the request
content" (V S1 §2.7), and 404, 405, 410 and 501 are heuristically cacheable (V S2). So every answer states its own
cacheability.

| Answer | Headers |
|---|---|
| An operation's answer, success or failure | `Cache-Control: no-store`. An answer reflects live state and a caller's rights. nabom-log does the same (L) |
| `schema`, `skills.list`, `skills.get` | `Cache-Control: max-age=<n>` with `private`, or `public` when the catalog is the same for every caller; `n` is the deployment's. `ETag`, an entity tag over `data` (weak when `meta` differs between two answers). A shared cache reuses an answer to a request with `Authorization` only under `public`, `must-revalidate` or `s-maxage` (V S3 §3.5) |
| The same, asked again with `If-None-Match` | `304 Not Modified` when the tag matches. `If-None-Match` compares weakly (V S2 §13.1.2), and a conditional `QUERY` is defined too (V S1 §2.6, A.5) |
| `GET /v1/openapi.json`, `GET /v1/schema/errors/<CODE>` | As `schema` |

With the house routes the tree is `GET /v1/schema`, which a browser, a proxy and a CDN cache today. No proxy or CDN
the house study read caches a `QUERY` (L, 06 A2).

This mirrors what MCP already asks of `tools/list` and `server/discover`: `ttlMs` is "analogous to HTTP
`Cache-Control: max-age`" and `cacheScope` to `public` and `private` (V S14 caching). One deployment setting feeds
both bindings.

### 4.11. Discovery

| Surface | Rule | Ground |
|---|---|---|
| OpenAPI | `GET /v1/openapi.json` is an **OpenAPI 3.2.1** document, derived as today. Each operation is the Path Item's `get`, `query`, `post`, `patch` or `delete`; `operationId` is the operation's name; `id` is a path parameter, the control arguments are query parameters, `Idempotency-Key` a header parameter, the rest the request body | 3.2.1 (2026-09-10) has `query`: "A definition of a QUERY operation, as defined in [RFC10008], on this path" (V S12). 3.1 cannot describe it; oRPC's generator refuses to (V S13) |
| OpenAPI, failures | Each failure response has the media type `application/problem+json` and a `FailureProblem` schema (the envelope's and the four members of 4.6) | — |
| OpenAPI, streams | A stream's `text/event-stream` response uses the Media Type Object's `itemSchema`, "a schema describing each item within a sequential media type", in place of `x-atip-stream` (V S12 §4.14). The exact item schema is written with the spec | P4: the standard member replaces atip's |
| OpenAPI, atip's own facts | `x-atip-effect`, `x-atip-idempotency`, `info.x-atip` stay | P4 |
| `Link` | `rel="next"` on a `GET` list (4.4); `Link: </v1/openapi.json>; rel="service-desc"` on an `OPTIONS` answer | A link target is a URI (V S7 §3.1). `service-desc` is a registered relation that RFC 9727 uses (V S8 §4) |
| api-catalog | `/.well-known/api-catalog`, a Linkset with `service-desc`, stays a SHOULD | V S8 §2, §3 |
| `schema` | The root operation `schema` stays the authoritative discovery: `GET /v1/schema` for the tree, `QUERY /v1/schema` with a selector. Everything above is derived from it | House rule 1.10: an operation with no resource sits at the root under a well-known name (L) |

### 4.12. Six operations on three surfaces

`acme` has no create or update today; `members.create`, `members.update` and `members.delete` are added here for
the illustration. Every row is one step and its three renderings. The CLI line is the mechanical one of 4.13; a
person may type any non-control argument as an option instead (`--where '…' --sort=-joinedAt`).

| Step `{operation, arguments}` | HTTP | CLI | MCP (`tools/call`) |
|---|---|---|---|
| A list with conditions. `members.list`, `{"where":{"role":"lead"},"sort":["-joinedAt"],"limit":50}` | `QUERY /v1/members?limit=50` with the body `{"where":{"role":"lead"},"sort":["-joinedAt"]}`. Answer `200`, `data.items`, `meta.page` | `acme members list --limit 50 --input='{"where":{"role":"lead"},"sort":["-joinedAt"]}' --json` | `read` with `{"operation":"members.list","arguments":{"where":{"role":"lead"},"sort":["-joinedAt"],"limit":50}}` |
| A get. `members.get`, `{"id":"41"}` | `GET /v1/members/41`. Answer `200`, the item | `acme members get 41 --json` | `read` with `{"operation":"members.get","arguments":{"id":"41"}}` |
| A create. `members.create`, `{"name":"Ada","role":"core","idempotencyKey":"k-7"}` | `POST /v1/members` with `Idempotency-Key: "k-7"` and the body `{"name":"Ada","role":"core"}`. Answer `201`, `Location: /v1/members/57` | `acme members create --input='{"name":"Ada","role":"core","idempotencyKey":"k-7"}' --json` | `write` with `{"operation":"members.create","arguments":{"name":"Ada","role":"core","idempotencyKey":"k-7"}}` |
| An update. `members.update`, `{"id":"41","role":"lead"}` | `PATCH /v1/members/41` with the body `{"role":"lead"}`. Answer `200`, the item | `acme members update 41 --input='{"role":"lead"}' --json` | `write` with `{"operation":"members.update","arguments":{"id":"41","role":"lead"}}` |
| A destructive delete, previewed. `members.delete`, `{"id":"41"}` | `DELETE /v1/members/41`. Answer `202`: `data.planDigest`, `data.effects`, `data.committed: false`, and the commit step in `meta.next[0]` | `acme members delete 41 --json` | `destructive` with `{"operation":"members.delete","arguments":{"id":"41"}}` |
| The same, committed. `members.delete`, `{"id":"41","commit":true,"planDigest":"sha256:9f2c…"}` | `DELETE /v1/members/41?commit=true&planDigest=sha256%3A9f2c…`. Answer `200`, `data.committed: true`; or `409`, `PLAN_STALE` | `acme members delete 41 --commit --plan-digest sha256:9f2c… --json` | `destructive` with `{"operation":"members.delete","arguments":{"id":"41","commit":true,"planDigest":"sha256:9f2c…"}}` |
| An action on an item. `members.tag`, `{"id":"41","tag":"oncall"}` | `POST /v1/members/41/tag` with the body `{"tag":"oncall"}`. Answer `200` | `acme members tag 41 --input='{"tag":"oncall"}' --json` | `write` with `{"operation":"members.tag","arguments":{"id":"41","tag":"oncall"}}` |

The envelope of each answer is the same on the three surfaces. What differs is the frame: a status and headers, an
exit status, `isError`.

### 4.13. A step on each surface, from the catalog alone

A caller holds a step `{operation, arguments}` from `meta.next` or `error.hint`, and the tree of the `schema`
answer. The tree gives, for each operation, its `effect` and, for an action, `on` (`"collection"` or `"item"`);
for each collection, its `parent` if it has one; and the `surface` (`"v1"`). Nothing else is needed: the five
standard verbs carry their `on` in their name, and the reserved arguments are the same in every tool.

| Part of the step | HTTP | CLI | MCP |
|---|---|---|---|
| The name `c.verb` | The path: `/{surface}/c`, then `/{id}` when the operation is on an item, then `/{verb}` when the verb is not one of the five. A root operation is `/{surface}/{verb}`. A parent goes before: `/{surface}/{parent collection}/{parent}/c…` | The words `c verb` after the tool's name | `params.arguments.operation`; `params.name` is the operation's `effect` |
| `id` (and `parent`) | A path segment, percent-encoded | The operand (`--parent <ID>` for a parent) | In `arguments` |
| `limit`, `cursor`, `all`, `fields`, `commit`, `planDigest` | URL parameters | Flags: `--limit`, `--cursor`, `--all`, `--fields`, `--commit`, `--plan-digest` | In `arguments` |
| `idempotencyKey` | The header `Idempotency-Key`, a Structured Field String | In `--input` | In `arguments` |
| Every other argument | The JSON body | `--input=<JSON>` | In `arguments` |
| The method | `list`, `get`, a `read` action, a `read` root operation: `GET` when no argument is left for the body, `QUERY` otherwise. `create`: `POST`. `update`: `PATCH`. `delete`: `DELETE`. Any other `write` or `destructive`: `POST` | — | — |
| Always | `Content-Type: application/json` with a body | `--json` | The protocol fields of `_meta` |

Worked through for the commit step of 4.12. The tree says that `members.delete` is `destructive`; `delete` is a
standard verb on an item.

```text
step   {"operation":"members.delete","arguments":{"id":"41","commit":true,"planDigest":"sha256:9f2c…"}}
HTTP   DELETE /v1/members/41?commit=true&planDigest=sha256%3A9f2c…
CLI    acme members delete 41 --commit --plan-digest sha256:9f2c… --json
MCP    tools/call  name=destructive  arguments={"operation":"members.delete","arguments":{"id":"41","commit":true,"planDigest":"sha256:9f2c…"}}
```

The MCP rendering already needed the effect (today's `spec/binding-mcp.md` 3.3). The HTTP rendering now needs it
too, and `on` for an action. The CLI rendering needs nothing but the step.

### 4.14. What changes in the house URL document

The improved rule is sections 4.1 to 4.4, 4.9 and 4.13. `05-rules.md` would be amended to match; memory-owner wrote
it and the owner approves its amendments. Its rules 1.1 to 1.3, 1.6's body, 1.7, 1.9 to 1.12, section 2 and
section 4 stand as they are.

| Line of `05-rules.md` (L) | Today | Amended | Why |
|---|---|---|---|
| 1.4, the five standard operations | Method and path only | Adds: a create answers `201` with `Location`; a `delete` carries no body; a `destructive` operation previews (`202`) until it is committed | The statuses are RFC 9110's (4.5); the preview is atip's and must mean the same on every surface |
| 1.5, a list is read in pages | "`limit` and `cursor` are URL parameters, and the answer is `{items, nextCursor}`" | The six control arguments are URL parameters (`all`, `fields`, `commit`, `planDigest` too). The answer is the envelope: `data.items`, and `meta.page.nextCursor` present exactly when more items follow | One rule for every control argument, and a `DELETE` has no body for `commit` (4.3). One envelope on three surfaces (4.4) |
| 1.6 and 1.8, `GET` or `QUERY` | A list with conditions is a `QUERY`; a read action is a `QUERY` "when it takes a body" | One sentence for every read: a `GET` when the request has nothing for a body, a `QUERY` otherwise. `sort` is a list of field paths, `-` for descending | A caller needs one rule to render a step; the house rule leaves the shape of `sort` open (5.2) |
| 3.5, the MCP tool | One tool `{service}_{collection}_{verb}` per operation | Three tools by effect, `read`, `write`, `destructive`, each taking `{operation, arguments}`; `operation` is the name | D50, the owner's words of 2026-12-01. It also settles the amendment proposed in the document's 8.1 |
| 3.6, the CLI command | A noun and the verb; "forca writes it singular … and keeps doing so" | The collection and the verb, as they are: `forca handoffs list` | One spelling of the name on three surfaces (11, decision 2) |
| 3.7, the table of where an argument travels | The next page is `nextCursor` on HTTP and MCP, `meta.page.nextCursor` on the CLI | `meta.page.nextCursor` on all three. New rows: `fields`, `commit`, `planDigest` (URL parameters; flags; `arguments`) and the idempotency key (`Idempotency-Key`; `--input`; `arguments`) | 4.3, 4.4 |
| 7, "Not decided here" | Error bodies, the answer's envelope, status codes: "no rule here maps them to HTTP" | Decided by `atip/2`'s HTTP binding: the envelope, the status of each condition, `application/problem+json` | 4.4 to 4.6. No service writes its own table again |

Rule 1.1 keeps its words ("the version is the first segment"); the document should add that the segment is the
version of the tool's surface, and that atip's contract version is never in a URL (4.2).

## 5. Reads with conditions: a query profile in the core

### 5.1. Decision: reserved arguments, in the core

A `list`, and any other read of a collection that filters, takes **reserved arguments**: the existing `limit`,
`cursor`, `all` and `fields`, and three new ones, `where`, `sort` and `include`. They are the house rule's query
object `{where, sort, include}` (L, 05 §1.6). They are core members, so the CLI, HTTP and MCP get the same query.
Their rules go into a new normative annex, `spec/annex-query.md` (Annex Q), as field selection has Annex F.

| Rejected | Why |
|---|---|
| Leave it to each tool | It is what exists: oqa and nabom-log call it `--filter`, kino `where`; oqa publishes its fields under `x-oqa`; forca has neither (L). An agent learns each |
| An HTTP-only rule | MCP and the CLI would each need their own. The house rule is one object on every surface (L, 05 §3.7) |
| One reserved argument `query: {where, sort, include}` | The house rules put the three at the top of the body, beside the operation's other arguments |

### 5.2. The arguments

| Argument | Value | Meaning | Control argument |
|---|---|---|---|
| `where` | `json`, an object | The conditions (5.3) | No: it decides the result set, a cursor is bound to it, and it travels in the body |
| `sort` | repeatable `string`: a field path, with a leading `-` for descending | The order. The tool appends the collection's `id`, so the order is total | No |
| `include` | `json`, an object: `{"<relation>": {"fields"?, "where"?, "limit"?}}` | Related rows to carry inside each item, one level deep, declared relations only | No |
| `limit`, `cursor`, `all` | as today | The keyset page; `meta.page` (4.4) | Yes: URL parameters on HTTP |
| `fields` | as today (Annex F) | The projection | Yes |

How the house shapes map (L):

| House | atip |
|---|---|
| kino `page: {size, cursor}` | `limit`, `cursor`: the house URL rules' own names |
| kino and nabom-log `sort: [{field, dir}]`; oqa `-startedAt,runId` | `sort: ["-startedAt","id"]`. It is oqa's form and the form `fields` has: a list of field paths. On the CLI it is `--sort=-startedAt,id` (a value that starts with `-` is written joined, `spec/binding-cli.md` 2.1). The house rules do not fix the shape; this is a choice (11, decision 8) |
| kino `include: {rel: {select, where, limit}}` | The same, with `select` named `fields` |
| oqa and nabom-log `--filter` | `--where`. House rule 3.7: an argument has one name on every surface |
| oqa `--offset` | Not in the profile. The house amendment that would allow it is not in force (L, 05 §8.3) |
| `summarize` (`groupBy`, `metrics`, `having`) | Not reserved arguments. It is a read action of a collection (`QUERY /v1/c/summarize`), as the house rule 1.9 makes it, with its own arguments and the collection's `where` |

The same request on the three bindings:

```json
{"operation": "members.list",
 "arguments": {"where": {"role": {"$in": ["lead", "core"]}, "$or": [{"profile.timezone": "Asia/Seoul"}, {"tags": {"$contains": "oncall"}}]},
               "sort": ["-joinedAt"], "include": {"owners": {"fields": ["name", "email"], "limit": 5}},
               "fields": ["name", "profile.name"], "limit": 50}}
```

- MCP: the object above through `read`.
- HTTP: `QUERY /v1/members?limit=50&fields=name,profile.name` with the body `{"where": …, "sort": …, "include": …}`.
- CLI: `acme members list --where '{"role":{"$in":["lead","core"]}}' --sort=-joinedAt --limit 50 --json`.

### 5.3. `where`

`where` is the Mongo-style object of the memory work `MEM-VIV-2611-0213-8` (L), with nothing added.

- A key is a field path (Annex F1) the collection declares queryable, or a logical operator.
- A value is a condition object `{"$op": value, …}`, or a bare value, which is `$eq`.
- The comparison operators are the fixed set `$eq $ne $lt $lte $gt $gte $in $nin $exists $contains $startsWith`. The
  logical operators are `$and`, `$or` (arrays of `where` objects) and `$not` (one).
- There is no `$regex`, no `$where`, no function, and no text a database would run. A field or an operator the
  collection does not declare is refused, never ignored: a dropped condition widens the result (L, kino §4.1;
  `spec/annex-design.md` S1 item 4).
- A condition the tool adds for the caller's rights is always joined with `and`. `where` narrows and never widens,
  and a cursor does not carry rights (L, kino §4.1; `spec/core.md` 14.4).

No neutral standard exists for a JSON filter: the house study found none from the IETF or the OpenAPI group, OData
`$filter` and AIP-160 are string expressions, and JSON:API leaves filtering open (L, 02 and 06; not read again
here). This is why the profile is an atip extension and not a standard's (8).

### 5.4. What the catalog declares

A collection that is queried declares `query` in its collection document. It is what oqa publishes under `x-oqa`,
what kino and the house rules call the registry, and what nabom-log's port spec holds per collection (L).

```json
{
  "collection": "members", "summary": "The members of a team",
  "query": {
    "defaultSort": ["-joinedAt"],
    "fields": [
      {"name": "role", "valueType": "enum", "possibleValues": ["lead", "core", "guest"], "operators": ["$eq", "$ne", "$in", "$nin"], "help": "The member's role"},
      {"name": "joinedAt", "domain": {"format": "date-time"}, "operators": ["$eq", "$lt", "$lte", "$gt", "$gte"], "sortable": true, "help": "When the member joined"},
      {"name": "profile.timezone", "operators": ["$eq", "$in", "$exists"], "help": "An IANA zone"},
      {"name": "tags", "repeatable": true, "operators": ["$contains", "$exists"], "help": "The member's tags"}
    ],
    "relations": [{"name": "owners", "many": true, "maxLimit": 20, "fields": ["name", "email"]}],
    "limits": {"depth": 4, "conditions": 32, "listItems": 100, "maxLimit": 500}
  }
}
```

| Member | Meaning |
|---|---|
| `defaultSort` | The order when `sort` is not given |
| `fields[]` | One entry per queryable field. It is declared with an argument's own members (`name`, a field path; `valueType`, `possibleValues`, `domain`, `repeatable`, `help`), and with `operators` (a subset of the eleven) and `sortable` |
| `relations[]` | What `include` may name: `many`, the per-parent `maxLimit`, the selectable `fields` |
| `limits` | The nesting depth of logical operators, the number of conditions, the length of an `$in` list, and the largest `limit` |

| Relation to | Rule |
|---|---|
| `limit`, `cursor`, `all` | Unchanged. A cursor is bound to `where`, `sort` and `include`, as to every argument that is not a control argument (`spec/core.md` 8.1.2) |
| `fields` and Annex F | A queryable field's `name` is an Annex F path into the item. Queryable and selectable are two declarations: a field may be one and not the other. A map's keys (F3) are queryable when the map is declared so |
| Annex V | Each field's value is checked by its `valueType` and `domain`, as an argument's is. Annex V has no recursion, so `Input` carries `where` as `{"type": "object"}`, and the `schemas` answer carries a schema `Where` generated from `query`, unrolled to `limits.depth`: clients read a recursive `$ref` unevenly (L, kino §4.1) |
| The error registry | One vocabulary: `INPUT_INVALID` with a pointer into the input document (`"/where/$or/1/tags"`) and the reserved reasons `UNKNOWN_FIELD`, `OPERATOR_NOT_ALLOWED`, `SORT_NOT_ALLOWED`, `RELATION_NOT_ALLOWED` and the existing `INVALID_VALUE`, each with `expected`. A query over its `limits` is `INPUT_TOO_LARGE`, reason `TOO_COMPLEX`. A bad cursor is `CURSOR_INVALID`. kino's nine query codes and nabom-log's `QUERY_INVALID` map to these |

### 5.5. Conditions as CEL

A read does not take CEL. `where` is compiled to a database query with bound values; an expression language is not.
CEL is the house's choice for the other job: a condition that is **stored and evaluated later**, over an event or a
request (a subscription's filter, a policy, a route) (L, `MEM-VIV-2611-0213-8`; forca's `planet subscription create
--filter`).

In atip such a condition is the value of an ordinary `string` argument. The proposal adds one thing: Annex V gives
the annotation `format` the value `"cel"`, so that the catalog says what the string is. The argument keeps a
`maxLength`, and a validator with a code of the tool's (`FILTER_INVALID`) states what the expression may read,
because `format` asserts nothing (`spec/annex-domains.md` V1).

## 6. The MCP binding

### 6.1. What stays

The three umbrella tools `read`, `write` and `destructive` of D50, `{operation, arguments}`, the envelope in
`structuredContent` and in one text block, `isError`, the fixed `tools/list`, `server/discover`, the per-request
protocol fields, and progress notifications for streams. Each was checked against MCP `2026-07-28` and holds.
`operation` now holds the house name (`members.list`), and `arguments` the whole input document, `id`, `limit` and
`cursor` included, as the house rule 3.7 gives MCP.

The house document's rule 3.5 still reads one tool per operation, and its amendment 8.1 one tool per area with
`{op, args}`; forca and nabom-log use the second (L). D50 is later and is the owner's own words: three tools by
effect, `{operation, arguments}`. The house document would say so (4.14).

| Check | Finding (V S14) |
|---|---|
| Annotations | `readOnlyHint` (default `false`); `destructiveHint` (default `true`, meaningful only when not read-only); `idempotentHint` (default `false`); `openWorldHint` (default `true`). Table T3b is right as it stands, and the hints are true of every operation a tool carries (P1) |
| The text block | "a tool that returns structured content SHOULD also return the serialized JSON in a TextContent block" |
| `resultType` | Required on every result; `"complete"` for these |
| Caching hints | Required on `server/discover` and `tools/list`; a `tools/call` result is not cacheable |
| Deterministic order | `tools/list` SHOULD be in a deterministic order: it is fixed |

### 6.2. Accepted work: an MCP task when the client declares the extension

The Tasks extension (`io.modelcontextprotocol/tasks`) is specified in the `ext-tasks` repository; its `2026-07-28`
schema is marked stable (V S15). A client declares it in the capabilities of each request; a server that negotiated
it MAY answer a `tools/call` with a `CreateTaskResult` (`resultType: "task"`); the client polls `tasks/get` (V S15).

**Rule.** An L2 server with an `async` operation advertises the extension in `server/discover`.

| The request's capabilities | The start call answers | The caller follows the work by |
|---|---|---|
| Declare `io.modelcontextprotocol/tasks` | A `CreateTaskResult`: `taskId` is the work's id, `status: "working"`, with `ttlMs` and `pollIntervalMs` | `tasks/get`, which the host calls without spending the model's turns |
| Do not | The accepted envelope (`meta.work`, `meta.next[0]`), as today | The monitor operation through `read`, as today |

The second row is not a fallback of atip's making: the extension forbids a task to a client that did not declare it,
"regardless of prior declarations" (V S15). Both rows render one core exchange, `spec/core.md` 9.

| atip | Task (V S15) | Note |
|---|---|---|
| `meta.work.state: "working"` | `status: "working"` | — |
| `"done"` | `"completed"`; `result` is the tool result holding the monitor's success envelope | `result` is "what the original request would have returned synchronously" |
| `"failed"` | `"completed"`; `result` has `isError: true` and the `…_FAILED` envelope | `failed` "MUST NOT be used for non-JSON-RPC errors, such as a tool result that completed with `isError: true`" |
| `"cancelled"` | `"cancelled"` | — |
| — | `"input_required"` | Never (6.3) |
| An unknown work id | JSON-RPC `-32602` on `tasks/get` | The extension's rule. Through `read`, the monitor still answers `…_NOT_FOUND` |
| Caller scoping (`spec/core.md` 14.4) | "Servers MUST perform authentication and authorization checks on each task-related request" | The same rule |
| A cancel operation | `tasks/cancel` is acknowledged; cancellation is cooperative | The core declares no cancel operation. A tool that has one runs it; otherwise the acknowledgement is all. An optional `async.cancel` in the catalog would make this exact and is not proposed for 2.0 |
| Progress | "`notifications/progress` … are not supported on tasks" | Progress stays for streams and for a monitor wait through `read` |

**Client support (V S14, the extension support matrix, read 2026-12-01).** Tasks: Claude (web), Claude Code, MCPJam
and Glean, 4 of 18 clients listed. Of the four harnesses the platform must support (omp, pi, Claude Code, Codex; L,
`MEM-VIV-2611-0222-6`), the matrix lists Claude Code only; omp, pi and Codex are not in it and were not tested. So
the monitor path is the one most hosts take, and it stays the base.

| Rejected | Why |
|---|---|
| Leave tasks out (D49) | P2: MCP has a signal for accepted work. A host that drives the poll keeps it out of the model's context |
| Tasks as the only form | Forbidden toward a client that did not declare them; 14 of 18 listed clients do not |
| A MAY for the server | The checker and a caller could not tell what a conforming server does |

### 6.3. Input-required results: for nothing

**Rule.** A server never answers `resultType: "input_required"`. `spec/binding-mcp.md` 2.2.4 stands.

An `InputRequiredResult` carries `inputRequests` (an elicitation, a sampling request, a roots request) or an opaque
`requestState`; the client retries the same call with `inputResponses` (V S14 mrtr). A server MUST NOT send a
request the client did not declare support for (V S14 mrtr). Sampling and roots are deprecated in this revision
(V S14 changelog).

| Candidate | Decision |
|---|---|
| Confirming a commit by elicitation | No. `spec/core.md` 7.5.4: only `commit: true` with a matching `planDigest` authorises. A preview is an ordinary result that every host shows and every binding has; an elicitation exists on one binding and for clients that declare it. nabom-log's MCP-only `confirm: true` goes the same way when it moves to `atip/2` |
| Asking for a missing argument | No. MCP itself classes an input error as a tool execution error "that language models can use to self-correct" (V S14 tools). The refusal with `hint.missing` is that. A form would ask the person for what the model should supply |
| A URL for a step only a person may take (a sign-in, a consent) | The one real fit: MCP requires URL mode for sensitive interactions (V S14 elicitation), and pelago's design names it (L, K6a B6.1). Not in 2.0: the result is not an envelope, so the same request would answer differently on MCP than on HTTP and the CLI; and the core has no member for a person's URL to derive it from (P2). It is the form to adopt if the core gains one |

Preview and commit stay the sole authorisation. The standard offers no better conformant form: MCP's own means of
confirmation are the host's prompt on `destructiveHint`, which atip already triggers, and elicitation, which is
above.

### 6.4. Resources, Skills and prompts

MCP's three server primitives differ by who decides: tools are "model-controlled", resources "application-driven",
prompts "user-controlled" (V S14). The model reaches a tool by itself; a host or its user reaches the other two.

With the house names, the guide operation `skills_show` becomes the collection `skills` with `skills.list` and
`skills.get` (`GET /v1/skills`, `GET /v1/skills/{id}`; the id is the guide's name). That is the house rule 1.7: an
action is used only when none of the five fits. It is also, word for word, the pair MCP's Skills extension defines.

| Surface | Decision | Context cost | Why |
|---|---|---|---|
| **Guides through the Skills extension** (`io.modelcontextprotocol/skills`) | **Yes**, at L2, as a derived surface beside `skills.list` and `skills.get` through `read` | Nothing in `tools/list`. A host that loads skills puts each guide's `name` and `description` in context, one line per guide: two for `acme` | A guide is an agent guide in Markdown; a skill is "workflow instructions" served as `SKILL.md` and read through `resources/read`, and "serving them over MCP keeps those instructions with the service they describe" (V S14 skills). It has the widest support of the extensions that are not MCP Apps: 9 clients in full and 3 in part, of 18 (V S14 matrix). The server declares `resources` and the extension, and serves `skills/list`, `skills/get` and `resources/read` for `skill://<name>/SKILL.md` (V S14 skills). The frontmatter needs a `description`, which a guide lacks today (7) |
| **The catalog as resources** (a resource for the tree, a resource template for an operation document) | **No**, in 2.0 | It would cost nothing: a resource is not in `tools/list`, and enters the context only when a host or a person attaches it. The tree for `acme`'s 16 operations is 2.6 KB when attached (L) | The cost is zero because no model reads it. The model reaches the catalog through `read` on every host. What a resource would add is the host's own caching, by `ttlMs` and `cacheScope`, which a tool result lacks (V S14 caching). No host the platform must support needs that today. Adding it later is compatible |
| **Prompts** | **No** | — | A prompt is a template a person picks. atip has nothing a person picks; a guide is a skill |

The Skills surface is derived from the same guides and checked for equality, as `openapi.json` is from the catalog.

### 6.5. Errors: MCP's two kinds

MCP separates protocol errors (an unknown tool, a request that fails the `tools/call` schema, a server error:
JSON-RPC errors that "models are less likely to be able to fix") from tool execution errors (an API failure, an
input validation error, a business logic error: results with `isError: true` that a model "can use to self-correct")
(V S14 tools). The binding's table already follows this line, and no row changes.

| Situation | MCP's kind | Answer |
|---|---|---|
| `params.name` is none of the three tools | Protocol: unknown tool | `-32602`, the envelope in `error.data` |
| No protocol version, another revision, another method | Protocol | `-32602`, `-32022`, `-32601` |
| A missing or unknown `operation`, the wrong tool, an input document that is not an object or fails `Input` | Tool execution: input validation | `isError: true` with the envelope. MCP names input validation among execution errors, so that the model can correct it |
| Every condition, `LIMITED` included; `INTERNAL` when an envelope can be built | Tool execution | `isError: true` with the envelope |
| A crash before an envelope exists | Protocol: server error | `-32603` |
| A task whose work failed | Tool execution, inside a completed task | 6.2 |

`isError` is `true` exactly when `ok` is `false`, as today. The `verdict` member changes nothing here: MCP has one
signal, and `error.refused` tells a caller the rest.

### 6.6. `outputSchema`

MCP's rule: when a tool declares an `outputSchema`, "servers MUST provide structured results that conform to this
schema", and `structuredContent` conforms to it "if one is defined"; no exception is stated for `isError: true`
(V S14 tools, schema). The envelope is therefore the only schema an umbrella tool can truthfully declare: it holds
for a success and for a failure. That rule stays.

Two changes, both for context and for intermediaries:

1. **A smaller schema.** `tools/list` is 3,159 bytes for the three tools, and 1,722 of them are the same
   `outputSchema` three times (L, `examples/mcp/tools-list.json`). The proposal declares
   `{"type":"object","required":["ok","meta"],"properties":{"ok":{"type":"boolean"}}}` and leaves the envelope's
   shape to the protocol, which a caller knows already. That saves about 1.5 KB in every session, and it is still
   true of every result.
2. **`x-mcp-header` on `operation`.** MCP lets a tool mark a parameter to be mirrored into an HTTP header
   `Mcp-Param-{name}` on Streamable HTTP, so that "network intermediaries (load balancers, proxies, WAFs)" can route
   and decide without parsing the body (V S14 tools). With umbrella tools a gateway sees only `read`. Marking
   `operation` with `"x-mcp-header": "Operation"` gives it the operation's name back, for 28 bytes a tool. A stdio
   client may ignore it.

A task result is not a tool result and has no `outputSchema`.

## 7. Core changes

`refused` keeps its meaning and stays the member every binding reads first.

| Binding | Outcome signal | Derived from |
|---|---|---|
| CLI | exit 0, 1, 2 | `ok`; `error.refused` (2 when `true`, 1 when `false`). Unchanged; `LIMITED` is a refusal, exit 2 |
| HTTP | the status | `ok` and the verb (200, 201, 202); for a refusal the condition (or the framing step); for `refused: false`, 504 for `TIMEOUT`, 422 for a verdict code, else 500 |
| MCP | `isError`; a task's status | `ok`; `meta.work.state` |

**Naming and the catalog.**

| Change | Where | Kind |
|---|---|---|
| The operation id is `[collection "."] verb` | `spec/core.md` 4.1.1 | Replaces words joined by `_`, groups of several words, and `pathShape` |
| Collections: `{collection, summary, parent?, singleton?, item?, query?}` in the tree; a collection document in place of the group document, selected by `schema` with `{"collection": …}` | 4.1.2, 12.3, 12.4, `schema/catalog.schema.json` | Replaces groups |
| The five standard verbs and their fixed shapes; `on` for an action, in its tree entry and in its operation document | new 4.1.5; 12.3, 12.5 | Added |
| Reserved argument `id`: the item an operation acts on. An item has the member `id` | 4.3.1; `spec/annex-design.md` S1 | Added |
| A `list` answers `data.items` | 8.1 | Fixed shape |
| Tree member `surface` (`"v1"`): the version of the tool's surface | 12.3 | Added |
| `skills_show` becomes `skills.get`; `skills.list` is added and replaces the `guides` member; a guide gains `description` | 4.1.3, 12.8, `schema/guide.schema.json` | Renamed; added |
| `OPERATION_REQUIRED` is the answer to a collection or nothing named where an operation is needed (the CLI's `acme members`; MCP without `operation`) | 4.1.2 | Reworded |
| `spec/binding-cli.md`: the words are the collection and the verb; `id` is the operand | 2 | Changed |

**Arguments, errors and the registry.**

| Change | Where | Kind |
|---|---|---|
| Condition `LIMITED`: "has used up an allowance that refills with time (a rate, a quota, a concurrency slot)"; `refused: true`, `retryable: true` | 6.2 (sixteen conditions) | Added |
| `UNAVAILABLE` no longer covers a rate or quota limit | 6.2.2 | Narrowed |
| `error.retryAfter`: a non-negative integer of seconds; allowed only where `retryable` is `true` | 6.1.1, `schema/error.schema.json` | Added |
| Registry entry `verdict: true`: the operation ran to its end and this code is its negative answer. Allowed only on a `FAILED` code. `UNVERIFIABLE` is a verdict by definition | 6.5, `schema/registry-entry.schema.json` | Added |
| Reserved arguments `where`, `sort`, `include`; the collection's `query`; the schema `Where` in a `schemas` answer | 4.3.1, 12.4, 12.6; new `spec/annex-query.md` | Added |
| Reserved reasons: `UNKNOWN_FIELD`, `OPERATOR_NOT_ALLOWED`, `SORT_NOT_ALLOWED`, `RELATION_NOT_ALLOWED` under `INPUT_INVALID`; `TOO_COMPLEX` under `INPUT_TOO_LARGE` | 6.4.3 | Added |
| `format: "cel"` | `spec/annex-domains.md` V1 | Added |
| "No operation argument ever travels in a URL path or query string" becomes: on HTTP the item's id travels in the path, the control arguments in the URL, the key in a header, and everything else in the body; a secret travels in none of the first three | 14.3; `spec/binding-http.md` 2.2 | Changed |
| An error code is at most 63 characters (9) | 6.2.1 | Added bound |
| Removed members | — | `pathShape`; the group document; the guide's `guides` |
| Renamed error members | — | None. `error.message` keeps its name; `detail` on HTTP is a copy of it |

A recommended code, not a core one: `RATE_LIMITED` (subject `RATE`, condition `LIMITED`) for a request rate, so that
tools spell the common case alike.

## 8. What stays an atip extension

Each of these has no standard on the transports atip binds, and each sits in a place the standard opens (P4).

| atip's own | Why no standard covers it | Where it travels |
|---|---|---|
| The envelope `{ok, data\|error, meta}` | HTTP and MCP each have a result frame; none is common to a command line, HTTP and MCP. The house rules leave it open | The body; RFC 9457 extension members; `structuredContent` |
| `meta.next` and `error.hint` steps | A link names a URI (V S7 §3.1). A step names an operation and its arguments, which is a method, a path, parameters and a body on HTTP, an argv on the CLI and a `tools/call` on MCP. No link relation, and no field of RFC 9457 or MCP, says "run this next". nabom-log's `next {method, path, body}` is the HTTP rendering of a step, and would not run on MCP |  The envelope |
| Conditions and the registries | HTTP has status codes and gRPC seventeen canonical codes (V S16); neither says whether anything changed (`refused`), nor names a subject. RFC 9457 leaves the problem type to the API | The envelope; `type` points at the entry |
| Plan digests, preview and commit | HTTP's conditional requests validate a representation of the target (4.9). MCP has a hint and a host prompt, not a digest the caller returns | Control arguments and `data` |
| Effects and idempotency classes | HTTP has safe and idempotent, two bits on a method. MCP has four hints on a tool. atip has three effects and four classes on an operation | The catalog; `x-atip-effect` in OpenAPI; the tool a call goes through on MCP |
| The `schema` catalog | OpenAPI describes HTTP only, `tools/list` MCP only. Neither can state constraints between arguments, the error registry, effects, or what a CLI needs. Both are derived from the catalog and checked for equality | A root operation |
| The query profile | No neutral standard for a JSON filter (5.3) | Arguments and the catalog |
| `error.retryAfter`, `meta.page`, `meta.work` | `Retry-After`, a next link and a task exist on one transport each. The envelope holds the fact once, and each binding sends its transport's signal from it (P2) | The envelope |

## 9. Room for gRPC

Whether effectrum or pelago will use gRPC is being asked of their owners. The core must not preclude a fourth
binding, and with this proposal it does not: P2 keeps every fact in the envelope, and no header or status is the
only carrier of one.

| gRPC has (V S16) | The core must keep |
|---|---|
| A method named `package.Service/Method` | A name that converts both ways: the collection is the service, the verb the method. `{collection}.{verb}` does |
| One request message | One input document of named arguments, no `null`, integers within ±(2^53−1). It is so. A `json` argument maps to `google.protobuf.Value` |
| Seventeen status codes, each with an HTTP mapping in `google/rpc/code.proto`: `INVALID_ARGUMENT` 400, `NOT_FOUND` 404, `ALREADY_EXISTS` 409, `PERMISSION_DENIED` 403, `UNAUTHENTICATED` 401, `RESOURCE_EXHAUSTED` 429, `FAILED_PRECONDITION` 400, `ABORTED` 409, `UNIMPLEMENTED` 501, `UNAVAILABLE` 503, `DEADLINE_EXCEEDED` 504, `INTERNAL` and `DATA_LOSS` 500 | A condition per code, from which a gRPC status follows as an HTTP status does. `LIMITED` gives `RESOURCE_EXHAUSTED` its own source |
| The richer error model: `google.rpc.Status` with `details`; `ErrorInfo.reason` is UPPER_SNAKE_CASE of at most 63 characters, with a `domain`; `RetryInfo.retry_delay`; `BadRequest.FieldViolation.field` | A code that fits `reason`: hence the bound of 63 characters in 7. `meta.tool` is the domain, `error.retryAfter` the delay, `error.field` the violation's field. The envelope itself can travel as one detail message |
| Server streaming | The stream's `start`, `event` and `end` items as messages; the outcome in `end` |
| `google.api.http` transcoding: `get`, `put`, `post`, `delete`, `patch`, or `custom {kind, path}` for another method, with path variables and `body` | The house routes are exactly what these annotations write: `get: "/v1/members/{id}"`, `patch`, `delete`, `post: "/v1/members/{id}/tag"`, and `custom: {kind: "QUERY", path: "/v1/members"}` |

One thing to hold to: no later change may put a fact only in an HTTP header or only in an MCP field.

## 10. Migration cost

Sizes are line counts read in this session. Effort is an estimate of the writer's, not a measurement. The new names
make this larger than a binding change: every operation id in the repository changes.

| Area | What changes | Size |
|---|---|---|
| `spec/core.md` (1,043 lines) | 4.1 (names, collections, the five verbs), 4.3 (`id`, three reserved arguments), 6 (a condition, two members, reasons), 8 (`data.items`, a new 8.3), 12.3 to 12.5 and 12.8 (collections in place of groups, `surface`, `query`, guides), 14.3, Appendix A | About twenty places; 4.1 and 12.3 to 12.4 rewritten |
| `spec/binding-http.md` (366 lines) | Rewritten from section 4 of this proposal: routes, methods, the four places of an argument, Tables T3 and T10, the problem body, OpenAPI 3.2.1, caching | All |
| `spec/binding-mcp.md` (351 lines) | 1.2, 2 (the name's pattern), 5 (Skills, the smaller `outputSchema`, `x-mcp-header`), 7 (tasks), 8 | About a third |
| `spec/binding-cli.md` (462 lines) | Words from the collection and the verb; `id` as the operand; `--where`, `--sort`, `--include`; `LIMITED` in the exit table | Section 2 and the tables that name commands |
| Annexes | New `annex-query.md`; `annex-domains.md` (`format: "cel"`); `annex-design.md` S1 and S2 (names, collections, `query`, `verdict`, `retryAfter`) | One new annex, two edits |
| `schema/` | `catalog` (collections, `surface`, `on`, `query`), `error`, `registry-entry`, `guide`, `step` (the name's pattern) | Five of ten files |
| `examples/` (core, cli, http, mcp) | Every operation of `acme` is renamed (`member_list` to `members.list`, `member_show` to `members.get`, …) and every document that names one is recorded again. `examples/http/` (12 files, 65 invalid cases) changes in every exchange: method, path, URL parameters, status, media type, headers, body. Five invalid cases become the valid form and need their opposites: `problem-details-body`, `status-422-on-invalid`, `status-429-on-unavailable`, `next-step-as-get`, `next-step-arguments-in-url` | All |
| `scripts/check.ts` (2,566 lines) | The name grammar, the catalog rules for collections, the HTTP exchange rules, the status table, the OpenAPI derivation, the MCP list; new rules for `query` and `where` | About half |
| `crates/atip` check (`check/exchange.rs` 1,336, `catalog_rules.rs` 1,042, `http.rs` 660, `mcp.rs` 513, `catalog.rs` 1,255, `error.rs` 840) | The same rules in Rust | The same share |
| `atip-check` drivers (`driver/http.rs` 794, `checks/http.rs` 1,105, `driver/mcp.rs` 1,050, `checks/mcp.rs` 804, `checks/cli.rs` 1,267, `fake-tool`) | The HTTP driver renders a step by 4.13 (it needs the tree), sends five methods, reads problem bodies, `201`, `202`, `304`; the MCP driver declares the tasks capability, polls `tasks/get`, reads `skills/list`; the CLI driver renders `collection verb <ID>` | All three drivers; the fake tool |
| TypeScript adapter `packages/atip` (`http.ts` 200, `mcp.ts` 219, `cli.ts` 419, `catalog.ts` 717, `codes.ts` 363, `core.ts` 1,104) | A router from names to routes; the split of an input document; the problem body; statuses; tasks and skills on MCP; `where` parsing and the `Where` schema; the collection declaration | `http.ts` and `mcp.ts` rewritten; `catalog.ts`, `cli.ts` edited |
| Rust adapter `crates/atip` (`http.rs`, `mcp.rs`, `outcome.rs`, `catalog.rs`) | The same. The crate frames HTTP itself, so `QUERY` and `PATCH` need no library change | The same |
| pelago pilot (`packages/surface`, `packages/contract`) | Its declarations already carry the `group.verb` name of its design (L); the wire id becomes that name. Routes by 4.2; input errors 422; problem bodies; `Idempotency-Key`; OpenAPI 3.2.1. Its scenarios that record routes, statuses and bodies are recorded again. Its 26 findings stay answered, but the ones about Table T10 are answered for routes that change | The surface package and its scenarios |
| nabom-log, when it moves from `atip/1` | Its routes already conform. What changes: `data.nextCursor` moves to `meta.page`; `meta.next {method, path, body}` becomes a step; its status table per code is replaced by 4.5; `OPERATION_REUSED` becomes `IDEMPOTENCY_KEY_CONFLICT`; `--filter` becomes `--where`; MCP `{op, args}` per plugin becomes the three tools; `confirm: true` becomes preview and commit | Its edge and its generated lists |
| forca, oqa, canon, when they move | forca: 308 commands of three words become a collection and a verb, in the plural; `PLANET_RATE_UNAVAILABLE` becomes a `LIMITED` code and `x-forca.retryAfter` becomes `error.retryAfter`; its HTTP client needs one setting to send `QUERY` (L, 05 §5). oqa: `GET` with `filter` as text becomes `QUERY`; `--filter` becomes `--where`; `x-oqa.query` becomes `query` | Per tool |

Nothing has shipped on `atip/2`, so there is no compatibility to keep: the old forms go in the same change as the
new ones arrive (D46).

**Not verified.** That every proxy between a caller and a deployment forwards `QUERY`: the owner's check and the
house rules' section 5 stand and were not repeated. That omp, pi and Codex handle a task result: they are not in the
matrix. The exact `itemSchema` of a stream in OpenAPI 3.2. oRPC version 1 was read at four pages only. How forca's
three-word commands fold into collections was not worked out; it is its owner's.

## 11. Decisions for the owner

| # | Decision | Recommendation | The tradeoff in one line |
|---|---|---|---|
| 1 | **The design.** (c) of section 4: an operation is declared once as `{collection}.{verb}` with one input document, the five standard verbs and the reserved argument `id` are core concepts, and each surface is a fold of it. Or (a), the house rules as written; or (b), today's routes with `QUERY` | (c) (4, opening; 4.1) | The house's URLs and one interface on three surfaces; every operation id changes, and an HTTP request can no longer be written from the name alone |
| 2 | **The CLI's words.** The collection and the verb as they are (`acme members list`), or a singular noun declared per collection (`acme member list`, forca's habit, the house rule 3.6) | As they are (4.1) | One spelling of a name everywhere and nothing more to declare; forca's commands lose their singular |
| 3 | **A list's answer.** `data.items` with the cursor in `meta.page.nextCursor` on every binding; no `nextCursor` in `data` | Yes (4.4) | One envelope on three bindings; nabom-log's HTTP and MCP answers move their cursor |
| 4 | **The house URL document.** Amend the seven lines of 4.14 | Amend it | The document and atip say one thing; memory-owner wrote it and the amendment is his to approve |
| 5 | **Preview and dry run answer 202**, and a commit travels as `?commit=true&planDigest=…` on a `DELETE`, a `PATCH` or a `POST` | Yes (4.5, 4.9) | A `DELETE` that deleted nothing never says 200; 202 then means "accepted" and "previewed", told apart by the envelope |
| 6 | **Failure body.** A problem details object that carries the whole envelope; or a flat problem object; or the envelope as it is | The first (4.6) | One error shape on three bindings and a standard media type; the message is in the body twice (`detail`, `error.message`) |
| 7 | **Statuses and their two core additions.** A registry member `verdict` (a negative verdict is 422, broken work stays 500); a sixteenth condition `LIMITED` (429) with `error.retryAfter` | Yes (4.5, 7) | True statuses and one retry member on every binding; tools mark their verdict codes and rename their rate codes |
| 8 | **The query profile's spellings.** `sort` as `["-field"]` (oqa's) or `[{field, dir}]` (kino's, nabom-log's); the CLI option `--where` or `--filter` | `["-field"]` and `--where` (5.2) | One shape that the CLI can type and one name on every surface; nabom-log and oqa rename an option, kino and nabom-log a shape |
| 9 | **MCP tasks.** Answer a task when the client declares the extension, the monitor otherwise | Yes, in 2.0 (6.2) | Hosts poll outside the model's context; two renderings of one exchange, with 4 of 18 clients using the first today |
| 10 | **MCP resources.** Guides through the Skills extension; the catalog not as resources; no prompts | As stated (6.4) | Guides reach hosts that load skills at one line each; the server gains `resources/read` and two methods |

Everything else in sections 4 to 6 follows from decision 1 or is within the atip owner agent's delegation: the
routes and methods, the version segment as the tool's surface, `GET` or `QUERY` by the request, 201, 410 for an
expired item, 422 for input errors, the statuses that stay, `Accept-Query`, the `Idempotency-Key` header (house
practice already), `Location` on a 202, caching, OpenAPI 3.2.1, no `If-Match`, no `Prefer`, no input-required
result, the smaller `outputSchema`, `x-mcp-header`.

## 12. Sources

Fetched on 2026-12-01.

| Key | Source | Address |
|---|---|---|
| S1 | RFC 10008, The HTTP QUERY Method (Standards Track, June 2026) | https://www.rfc-editor.org/rfc/rfc10008.txt |
| S2 | RFC 9110, HTTP Semantics | https://www.rfc-editor.org/rfc/rfc9110.txt |
| S3 | RFC 9111, HTTP Caching | https://www.rfc-editor.org/rfc/rfc9111.txt |
| S4 | RFC 9457, Problem Details for HTTP APIs | https://www.rfc-editor.org/rfc/rfc9457.txt |
| S5 | RFC 6585, Additional HTTP Status Codes | https://www.rfc-editor.org/rfc/rfc6585.txt |
| S6 | RFC 9651, Structured Field Values for HTTP | https://www.rfc-editor.org/rfc/rfc9651.txt |
| S7 | RFC 8288, Web Linking | https://www.rfc-editor.org/rfc/rfc8288.txt |
| S8 | RFC 9727, api-catalog | https://www.rfc-editor.org/rfc/rfc9727.txt |
| S9 | RFC 7240, Prefer Header for HTTP | https://www.rfc-editor.org/rfc/rfc7240.txt |
| S10 | draft-ietf-httpapi-idempotency-key-header-09 (2026-11-21) | https://datatracker.ietf.org/doc/draft-ietf-httpapi-idempotency-key-header/ |
| S11 | draft-ietf-httpapi-ratelimit-headers-12 (2026-11-20) | https://datatracker.ietf.org/doc/draft-ietf-httpapi-ratelimit-headers/ |
| S12 | OpenAPI Specification 3.2.1 (2026-09-10) | https://spec.openapis.org/oas/v3.2.1.html |
| S13 | oRPC: the documentation index and the pages RPC Protocol, RPC Handler, OpenAPI Routing, Input and Output Mapping, Bracket Notation, OpenAPI Handler, OpenAPI Specification, Error Handling, AsyncIteratorObject, Contract-First, Procedure Contract, MCP Integration (version 2); OpenAPI Routing, Input/Output Structure, Event Iterator, OpenAPI Specification (version 1); `packages/client/src/error.ts` and the release list of the repository | https://orpc.dev/llms.txt (https://orpc.unnoq.com/llms.txt redirects to it); https://orpc.dev/docs/…; https://v1.orpc.dev/docs/…; https://github.com/middleapi/orpc |
| S14 | MCP `2026-07-28`: Tools, Multi Round-Trip Requests, Resources, Prompts, Elicitation, Caching, Discovery, Overview (`_meta`), Key Changes, Schema Reference; Extensions Overview; Tasks; Skills; the Extension Support Matrix (its HTML, where the check marks are) | https://modelcontextprotocol.io/specification/2026-07-28/…; https://modelcontextprotocol.io/extensions/overview; …/extensions/tasks/overview; …/extensions/skills/overview; https://modelcontextprotocol.io/extensions/client-matrix |
| S15 | The Tasks extension's specification and README | https://github.com/modelcontextprotocol/ext-tasks/blob/main/specification/2026-07-28/tasks.md |
| S16 | gRPC: `google/rpc/code.proto`, `status.proto`, `error_details.proto`, `google/api/http.proto`; the error guide and core concepts of grpc.io | https://github.com/googleapis/googleapis/tree/master/google; https://github.com/grpc/grpc.io/tree/main/content/en/docs |

Recalled and not read here: RFC 5789 (`PATCH`), Smithy's error fault, and the standards the house study read for
JSON filters (OData, AIP-160, JSON:API).
