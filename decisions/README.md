# Decisions

A decision record keeps one decision the owner took about ATIP, in the words it was taken, with the date, the version
of the spec it went into and the spec sections it touched. The spec and its annexes carry none of this: they say what a
tool and a caller must do, and a record here says why. Ids never change. A reason to change a decision goes through
`spec/core.md` 13: a change that breaks a conforming tool or caller is `atip/2`. The text of D1 to D44 is kept as taken, so a
section number inside one is that of the release that took it; the `atip/1` spec is at the tag `v1.6.2`, and the guide
that mapped the 1.2 sections to the 1.3 ones went with it. Non-normative documents cite a record as `decisions/D<n>` (D48).

| ID | Date | Version | Decision |
|---|---|---|---|
| D1 | not recorded (before 2026-10-28) | before 1.0.0, revision not recorded | [Nested envelope](D1-envelope.md) |
| D2 | not recorded (before 2026-10-28) | before 1.0.0, revision not recorded | [Error object and registry](D2-errors.md) |
| D3 | not recorded (before 2026-10-28) | before 1.0.0, revision not recorded | [Exit statuses](D3-exits.md) |
| D4 | not recorded (before 2026-10-28) | before 1.0.0, revision not recorded | [Command grammar](D4-grammar.md) |
| D5 | not recorded (before 2026-10-28) | before 1.0.0, revision not recorded | [The `schema` self-description](D5-self-description.md) |
| D6 | not recorded (before 2026-10-28) | before 1.0.0, revision not recorded | [Whole-command JSON input](D6-input-document.md) |
| D7 | not recorded (before 2026-10-28) | before 1.0.0, revision not recorded | [Preview by default, commit with a plan digest](D7-destructive-preview.md) |
| D8 | not recorded (before 2026-10-28) | before 1.0.0, revision not recorded | [The guide ships in the binary](D8-guide.md) |
| D9 | not recorded (before 2026-10-28) | before 1.0.0, revision not recorded | [Spec style](D9-spec-style.md) |
| D10 | not recorded (before 2026-10-28) | before 1.0.0, revision not recorded | [Rust and TypeScript approaches, one shared checker](D10-approaches.md) |
| D11 | 2026-10-28 | before 1.0.0, answers to the revision-1 questions | [Owner decisions on the revision-1 open questions](D11-revision-1-questions.md) |
| D12 | 2026-10-28 | revision 3, before 1.0.0 | [Owner decisions on the revision-2 open questions](D12-revision-2-questions.md) |
| D13 | 2026-10-28 | revision 3, before 1.0.0 | [The contract is named ATIP, Agent Terminal Invocation Protocol](D13-name.md) |
| D14 | 2026-10-28 | revision 3, before 1.0.0 | [OpenCLI is ignored](D14-opencli.md) |
| D15 | 2026-10-28 | revision 3, before 1.0.0 | [The exit rule](D15-exit-rule.md) |
| D16 | 2026-10-29 | revision 4, before 1.0.0 | [Owner decisions on the revision-3 open questions](D16-revision-3-questions.md) |
| D17 | 2026-10-29 | revision 5, before 1.0.0 | [`domain` is a fixed interoperable profile](D17-domain-profile.md) |
| D18 | 2026-10-29 | revision 6, before 1.0.0 | [No `anyOf` and no array length keywords in `json` domains](D18-json-domains.md) |
| D19 | 2026-10-30 | 1.0.0 | [1.0.0 adopted](D19-release-1-0-0.md) |
| D20 | 2026-10-31 to 2026-11-01 | 1.1.0 | [Versions, caller tolerance and `meta.contractVersion`](D20-versions.md) |
| D21 | 2026-10-31 to 2026-11-01 | 1.1.0 | [`error.reason`](D21-error-reasons.md) |
| D22 | 2026-10-31 to 2026-11-01 | 1.1.0 | [A warning registry of its own](D22-warning-registry.md) |
| D23 | 2026-10-31 to 2026-11-01 | 1.1.0 | [Bracketed field paths](D23-field-path-brackets.md) |
| D24 | 2026-10-31 to 2026-11-01 | 1.1.0 | [No per-command member for `--json`](D24-no-json-member.md) |
| D25 | 2026-10-31 to 2026-11-01 | 1.1.0 | [New SHOULD and MAY rules](D25-should-and-may-rules.md) |
| D26 | 2026-10-31 to 2026-11-01 | 1.1.0 | [Clarifications of 1.1](D26-clarifications.md) |
| D27 | 2026-10-31 to 2026-11-01 | 1.1.0 | [A minor never makes a conforming tool non-conforming](D27-minor-compatibility.md) |
| D28 | 2026-10-31 to 2026-11-01 | 1.1.0 | [The caller's view of a document](D28-caller-view.md) |
| D29 | 2026-10-31 to 2026-11-01 | 1.1.0 | [Caller treatment of unknown listed values](D29-unknown-values.md) |
| D30 | 2026-11-01 | 1.1.1 | [Patch 1.1.1](D30-patch-1-1-1.md) |
| D31 | 2026-11-01 | 1.1.2 | [Patch 1.1.2](D31-patch-1-1-2.md) |
| D32 | 2026-11-02 | 1.2.0 | [Paging, field selection and the stateless checks](D32-paging-and-selection.md) |
| D33 | 2026-11-02 | 1.2.0 | [`STOPPED_MIDWAY`](D33-stopped-midway.md) |
| D34 | 2026-11-02 | 1.2.0 | [Wording and checker rows released with 1.2.0](D34-patch-wording-1-2.md) |
| D35 | 2026-11-02 | 1.2.1 | [Patch 1.2.1](D35-patch-1-2-1.md) |
| D36 | 2026-11-03 | 1.3.0 | [ATIP is a protocol](D36-protocol.md) |
| D37 | 2026-11-03 | 1.3.1 | [The conformance checker's description](D37-checker-description.md) |
| D38 | 2026-11-04 | 1.4.0 | [A small, compact self-description](D38-compact-self-description.md) |
| D39 | 2026-11-04 | 1.4.1 | [Patch 1.4.1](D39-patch-1-4-1.md) |
| D40 | 2026-11-04 | 1.4.2 | [Patch 1.4.2](D40-patch-1-4-2.md) |
| D41 | 2026-11-05 | 1.5.0 | [`\p{White_Space}` in domain patterns](D41-white-space-pattern.md) |
| D42 | 2026-11-12 | 1.6.0 | [Comma-separated lists for repeatable options](D42-comma-lists.md) |
| D43 | 2026-11-12 | 1.6.0 | [Path shape for large CLIs](D43-path-shape.md) |
| D44 | 2026-11-12 | 1.6.0 | [An option name has one meaning within its group](D44-option-scope.md) |
| D45 | 2026-11-30 | 1.6.2 | [The contract is named ATIP, Agent Transport-Independent Protocol](D45-name-transport-independent.md) |
| D46 | 2026-11-30 | 1.6.2 | [Scope beyond the CLI: MCP and HTTP API under one convention](D46-beyond-the-cli.md) |
| D47 | 2026-11-30 | 1.6.2 | [zod instead of ajv in the TypeScript code](D47-zod.md) |
| D48 | 2026-11-30 | 1.6.2 | [Decisions are kept in decisions/, never in the spec or its annexes](D48-decisions-outside-the-spec.md) |
| D49 | 2026-12-01 | 2.0 (draft) | [The design of atip/2: one core, three bindings](D49-atip-2-design.md) |
| D50 | 2026-12-01 | 2.0 (draft) | [The MCP binding serves umbrella tools, one per effect](D50-mcp-umbrella-tools.md) |
| D51 | 2026-12-01 | TS 0.3.0 | [Operations take zod or Effect Schema; atip needs no JSON Schema validator](D51-schema-libraries.md) |
| D52 | 2026-12-01 | 2.0 (draft) | [The MCP binding follows the latest MCP revision only](D52-mcp-latest-revision.md) |
| D53 | 2026-12-01 | 2.0 (draft) | [Follow the global standards first; add only what atip needs](D53-standards-first.md) |
| D54 | 2026-12-01 | 2.0 (draft) | [One declaration folded into three surfaces; existing tools follow](D54-one-declaration-three-surfaces.md) |
| D55 | 2026-12-01 | 2.0 (draft) | [ATIP's URL is atip.chorok.dev](D55-atip-chorok-dev.md) |
| D56 | 2026-12-02 | 2.0 (draft) | [Each MCP tool declares its operations in an enum](D56-mcp-operation-enum.md) |
| D57 | 2026-12-02 | 2.0 (draft) | [Specifications are numbered, one protocol to a number](D57-numbered-specifications.md) |
| D58 | 2026-12-02 | 2.0 (draft) | [`spec/` is divided into 55 numbered specifications](D58-spec-split.md) |
| D59 | 2026-12-03 | 2.0 (draft) | [The atip owner agent is the editor](D59-editor.md) |
| D60 | 2026-12-03 | 2.0 (draft) | [A minor of `atip/2` is a fixed list of specification revisions](D60-minor-is-a-list-of-revisions.md) |
| D61 | 2026-12-03 | 2.0 (draft) | [The packages are released while the specifications are `draft`; minor `2.0` closes at `candidate`](D61-release-as-draft.md) |
| D62 | 2026-12-03 | 2.0 (draft) | [A contract version of `atip/2` is `MAJOR.MINOR`: there is no patch number](D62-no-patch-number.md) |
| D63 | 2026-12-03 | 2.0 (draft) | [A conformance level is stated per sentence: the header names the level of the body, a sentence of another level says "At Lx"](D63-level-is-per-sentence.md) |
| D64 | 2026-12-03 | 2.0 (draft) | [`id` and `parent` admit `:` and `@`: the pattern is `^[A-Za-z0-9._~:@-]+$`](D64-id-admits-colon-and-at.md) |
| D65 | 2026-12-03 | 2.0 (draft) | [Four levels the design table did not settle: effects at L0, MCP discovery from L1, the registry URL a MUST from L1, paging mandatory](D65-four-level-rows.md) |
| D66 | 2026-12-05 | 2.0 (draft) | [A CLI batch element that is not an object is named: `field` is `"/<index>"`](D66-batch-element-field.md) |
