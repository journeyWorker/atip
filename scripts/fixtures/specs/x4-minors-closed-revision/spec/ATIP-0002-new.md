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

## 9. Minors

<!-- minor 2.0 of atip/2, closed. Fixed by hand. -->

| Specification | Revision | Title |
| --- | --- | --- |
| `ATIP-0001` | 9.9 | Old thing |
| `ATIP-0002` | 1.1 | New thing |

<!-- end minor 2.0 -->
