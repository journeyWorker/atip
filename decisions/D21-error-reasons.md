# D21. `error.reason`

Date: 2026-10-31 to 2026-11-01 · Version: 1.1.0 · Where: 7.1, 7.3.2, 7.3.3, 7.6

`error.reason`: an optional UPPER_SNAKE sub-reason registered under its code (`reasons: [{reason, meaning, fix}]` on registry entries), unique within the code, never emitted unregistered, sharing the code's exit. Callers may branch on code and reason. Reserved reason names for the reserved codes that cover several situations. Finer codes stay allowed only instead of `USAGE`.
