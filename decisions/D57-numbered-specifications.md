# D57. Specifications are numbered, one protocol to a number

Date: 2026-12-02 · Version: 2.0 (draft) · Where: `spec/ATIP-0000.md`, `spec/ATIP-0000.header.schema.json`

> 이거 그.. rfc 대로 해 stable 기준. 프로포절하고 스탠다드로 들어간거하고 다르잖아. 스탠다드 들어간것만 스테이블임
> (2026-12-01, decision queue, on what counts as a stable contract)

> 근데 왜 번호가 다 0000 0001 이냐. 정한 규칙이 그렇게 많이 없어?? nostr nip 보면 번호별로 프로토콜 엄청 많잖아
> 전체규약을 한 번호로 묶으려는거 아니지
>
> 그니까 나눠서 하렴..
> (2026-12-01, as relayed by another product's owner agent to the owners of atip and a third product)

> 질문. RFC 나 NIP 나 다른 것들도 그.. 프로토콜 넘버는 시리얼하게 하지? 예를들어 mcp 규약은 100번대 뭐 이런식으로
> 하진 않지? 그 프로토콜이 늘어나면 커버가 안되니까. 근데 100개까지 프로토콜이 늘어날 수도 있나.. 한 영역에.
> (2026-12-02, decision queue)

> 1. 그니까.. 프로토콜을 나누는 기준은. 컴포넌트랑 똑같아. 단일 책임이야.
> 2. 프로토콜이 0000 으로 묶여있는데, 그 안에 일부만 업데이트할 일이 생기면 그 프로토콜 전체가 무효되고 새 프로토콜이
> 올라와야하는데.
> 3. RFC 들이 새로운게 올아올때 앞선 뭐를 무효한다. 아니면 이어진다. 이렇게 표현하잖아.
> 4. 그런것처럼 프로토콜이 퉁쳐서 되어있으면 안돼.
> 5. 그래야 프로토콜 단위로 프로포절, 스탠다드도 합의한 건에 대해 바로바로 등극되지.
> (2026-12-02, in session)

The specifications of atip and two other products of the team are numbered documents: `ATIP-NNNN`, `EFX-NNNN`, `PEL-NNNN`. The
owner approved the form the three owners agreed on (decision queue, 2026-12-01, without words),
and a later queue item (2026-12-02) for atip's own split.

What the owner decided, in his words above:

- **One protocol to a number, by single responsibility.** A document that holds several protocols is replaced whole
  when one of them changes, and none of them can enter the standard before all are agreed. A new document says which
  one it replaces, or which one it continues.
- **Numbers are serial.** No range of numbers stands for an area.
- **Only what has entered the standard is stable.** A proposal, a draft and a candidate are not.

`spec/ATIP-0000.md` writes this down as a grammar that the three repositories share: the form of an id, the header,
the five status words, the registries, the revision classes, who decides, and seven rules for a check. It holds
nothing of the atip protocol. It lives in atip because atip's repository is public and a public specification cannot
depend on a document its readers cannot open. The owners of the other two products reviewed it.

The owner chose to put the grammar on the main branch before atip's documents are split ("응 둘 다해", 2026-12-02, in
session, to the question whether `ATIP-0000` may go in first). That queue item had asked for one pull request; the split
now follows protocol by protocol, each taking its number when it merges.

**The atip owner agent's choices, which the owner may change.**

- The test for single responsibility is replacement: a part that could be revised, proposed, made stable or replaced
  without the rest is a specification of its own (`spec/ATIP-0000.md` 1.1).
- A `stable` specification does not depend on a draft or a candidate (rule R3). The agreed text named drafts only;
  the owners of the other two products asked for the stricter rule.
- atip's own parameters (editor, number of implementations, registries, deprecation windows) are not in `ATIP-0000`.
  They come in a document of their own with the first numbered specification of the protocol.
