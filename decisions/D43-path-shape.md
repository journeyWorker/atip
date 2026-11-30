# D43. Path shape for large CLIs

Date: 2026-11-12 · Version: 1.6.0 · Where: 4.1.1, 9.3, 15.7, 15.10, Annex S2 rule 19

Large CLIs (an umbrella tool over several products) need paths of product, subject and verb, so the two-word SHOULD of D11.14 is withdrawn. The tree MAY declare `pathShape`, one kebab-case label per word of a full-length path; no path is longer (Annex S2 rule 19), and in a shorter path only the last word, the verb, has a fixed role. A tree without one SHOULD keep paths to three words. The shape lives in the tool's self-description, where a caller reads it, rather than in a checker's configuration; the labels only tell an agent what each word names. Withdrawing a SHOULD and adding an optional member fails no tool (15.1). The checker's L1.depth stays advisory and reports the limit it used.
