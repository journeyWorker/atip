# D22. A warning registry of its own

Date: 2026-10-31 to 2026-11-01 · Version: 1.1.0 · Where: 7.4.3, 7.5, 9.1

A warning registry of its own: `schema --warnings` and `schema --warning <CODE>`, entries `{code, meaning, fix}`. A 1.1 tool SHOULD register warning codes there; a warning in the error registry with exit 1 stays valid. A situation reported both ways is registered in both. `--error` given a warning-only code refuses with a hint to `--warning`.
