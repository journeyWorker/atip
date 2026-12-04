---
id: "ATIP-0002"
title: "New thing"
status: "candidate"
requirement: "optional"
binds: ["tool","caller"]
wire: "atip/2"
depends: ["ATIP-0000@1.1","EFX-0003@1.0"]
replaces: ["ATIP-0001"]
registers: ["fx-names"]
conformance: "conformance/fx.md"
implemented-in: ["impl/names.ts","journeyWorker/other@abcdef0"]
x-level: "L1"
revisions:
  - {"rev":"1.0","date":"2026-01-02","class":"major","summary":"first draft","author":"a-1","reviewer":"r-1","status":"draft","pins":[{"spec":"EFX-0003@1.0","commit":"abcdef0"}]}
  - {"rev":"1.1","date":"2026-01-02","class":"minor","summary":"candidate","author":"a-1","reviewer":"r-1","status":"candidate","migration":"none"}
---

# ATIP-0002: New thing

Fixture text.

## 2. The L2 heading

| Step | Text |
|---|---|
| 1. First | A cell with a lone ` backtick that names L1. |
| 2. Second | A second cell with a lone ` backtick. |
