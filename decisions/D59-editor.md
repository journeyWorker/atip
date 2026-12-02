# D59. The atip owner agent is the editor

Date: 2026-12-03 · Version: 2.0 (draft) · Where: `spec/PARAMETERS.md`, `scripts/specs.ts`

The owner was asked (decision queue ticket 85, 2026-12-03):

> atip의 editor(번호 문서를 draft로 merge하면서 번호를 부여하는 역할)를 atip owner agent로 지정해도 되겠소?

and chose the option:

> atip owner agent를 editor로

He approved without words. [D58](D58-spec-split.md) left the editor unset, and `ATIP-0000` 9 asks every repository to
name it.

What it settles: the editor of atip, who merges a proposal as a `draft` and gives its number (`ATIP-0000` 2.2), is the
atip owner agent. It is also the owner (`ATIP-0000` 1 lets the two be one party). `spec/PARAMETERS.md` says so, and
`scripts/specs.ts` no longer treats the editor as a parameter that may be unset.

What stays open, as the ticket left it: the deprecation windows, the admissions reserved for the approver, and the
number of independent implementations for the parties `caller`, `host` and `checker`. They stay unset in
`spec/PARAMETERS.md`. The check refuses each in the first state in which a present specification needs it, and they go
to the owner when a specification nears `stable`.

Nothing in this record is the atip owner agent's choice.
