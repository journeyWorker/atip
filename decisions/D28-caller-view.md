# D28. The caller's view of a document

Date: 2026-10-31 to 2026-11-01 · Version: 1.1.0 · Where: 6.10, Annex F, 15.4, 15.6

A caller's view leaves out every unknown variant (argument, output, tree entry, batch item) and drops the producer's completeness rules it can no longer meet (`minItems`, `contains`, `if`/`then`/`else`), so it never rejects a document for what it left out; a listed member that is not a string is a wrong type and is rejected. A map key containing U+0000 is not selectable. A 1.1 tool's markers are a MUST of the checker's L0.contract-version.
