<!--
Title: type(scope): summary, e.g. feat(registry): add /register
Open as a draft until every box below is ticked, then mark it ready for review.
-->

## What changed

<!-- A plain explanation of what was done and why, with no fluff, in 150 words or fewer. On merge this becomes the commit message, so it should make sense on its own. Avoid @mentions here. -->

Closes #

## How it was tested

<!-- Commands you ran and anything you checked by hand. A bug fix includes a test that failed before the fix. -->

- [ ] `bun test`
- [ ] `bun run typecheck`
- [ ] `bun run lint`

## Checklist

- [ ] One issue per PR, and the issue's "Done when" cases are tests in this PR
- [ ] Any new dependency has a reason given above
- [ ] Schema changes include a generated migration, and no merged migration was edited
- [ ] New tables that hold personal data are added to the cleanup schedule (#45)
- [ ] No secrets, `.env`, exports or server messages are committed

## Author confirmation

<!-- Only the human author ticks these. An agent never does. -->

- [ ] I understand this change and how it was tested
- [ ] I personally reviewed the complete diff after the latest change (agent review does not count)

---

**AI Disclosure**

<!-- Write this yourself, not an agent: what the LLM did and whether it came up with the idea, wrote the code, or reviewed it. If no LLM was used, write "None". -->

- Model:
- Platform/Tool:
- Human Oversight: <!-- fully reviewed | partially reviewed | unreviewed -->
- Prompt Summary:
