# D55. ATIP's URL is atip.chorok.dev

Date: 2026-12-01 · Version: 2.0 (draft) · Where: `schema/*.json` (`$id`), `spec/core.md` 13.6, `site/`

> cloudflare 개인계정에 chorok.dev url 이 있다. atip.chorok.dev 를 쓰면된다 url 은.

> cf cli 있잖아. 너가 좀 해라

ATIP's URL is `https://atip.chorok.dev`. The published schemas take the `$id` base `https://atip.chorok.dev/2/`, in
place of `https://atip.dev/2/`, which was a placeholder the project never owned.

The site is served from the owner's personal Cloudflare account, where the zone `chorok.dev` lives. The atip owner
agent set it up with the `cf` CLI at the owner's word: a Worker with static assets, `atip-site`, on the custom domain.
`site/README.md` says how it is built and deployed.

An `$id` stays an identifier, not a location (`spec/core.md` 13.6.1). The site makes the identifier resolve as well.
