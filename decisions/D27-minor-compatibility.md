# D27. A minor never makes a conforming tool non-conforming

Date: 2026-10-31 to 2026-11-01 · Version: 1.1.0 · Where: 6.10, Annex F, 7.1.2, 7.5.2, 10.2, 15.5, 15.6, 15.7

A minor never makes a 1.0-conforming tool non-conforming: a 1.1 rule that would (map cut nodes, command-line hints, `--input` twice as `USAGE`) applies only to a document that declares 1.1, and a 1.0 tool keeps 1.0's behaviour; dual warning/error registration applies only to a tool that keeps a warning registry. A 1.1 tool sets `contract` and `contractVersion` everywhere, so an unmarked document is always 1.0. Callers build a view of a document with unknown listed values before validating it.
