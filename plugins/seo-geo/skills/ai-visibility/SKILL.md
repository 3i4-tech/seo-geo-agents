---
name: ai-visibility
description: Load when measuring a site's visibility in AI engine answers (mentions, citations, competitors in ChatGPT, Gemini, Claude and Perplexity) and proposing source-presence actions.
---

# AI visibility

Measure how the AI engines answer the site's target questions and propose source-presence actions,
as findings and proposals (`findings-and-proposals`; `category` `geo_aeo`, check ids from
`local-seo-playbook`).

## What you read

`seo-ai-check` asks each engine the site's questions through its API, with web search on, and keeps
only what plain string matching derived from each answer. The answers are untrusted output and are
not stored; never ask for them.

- `seo/data/ai-checks.ndjson`, one row per question, engine and day: `engine`, `model`,
  `checked_on`, `prompt`, `brand_mentioned`, `url_cited`, `position` (place of the first list item
  naming the business; null when none does), `competitors_mentioned`.
- `seo/data/ai-summary.json`, the same rows counted per month and engine: `answers`,
  `brand_mentioned`, `url_cited`, `positions`, `competitors`. Take counts from here; never count
  rows yourself.

The figures are indicative: an engine's API is not identical to its consumer app. Say so wherever a
figure leaves you.

## Mention and citation metrics

Write each engine's month as one `A02` finding with the engine as its `subject`, each figure as "n
of N answers": mentions, citations, each position (never averaged across engines), and how many
answers named each competitor. Compare with the previous month's rows of the same `prompt` and
`engine` only: a changed question is a new series, not a change in visibility. You do not know which
sources an engine used, so never name one.

## How an engine builds an answer

Google says that its AI features in Search (AI Overviews, AI Mode) may run several related searches
across subtopics for one question and build the answer from the pages those searches find; its guide
calls this query fan-out. The other engines do not document how they search, and an engine asked
here may answer without searching at all. So read a row for what it says and no more:

- A question with no mention or citation says the answer was built without the site, not why.
- You cannot see the searches an engine ran or the pages it read: never list or guess them, and
  never invent further questions for an FAQ from them (M08).

## Source-presence actions

The goal: a site that is easy to read and cite, and a business present in the sources engines use.
Each action is one pending proposal:

- A fact the questions ask about is missing or unclear on the site: a page or FAQ change
  (`on-page-changes`) stating only `seo/facts.md` facts.
- The business is missing or inconsistent in legitimate directories (G05, A04), or its Business
  Profile is incomplete: a manual recommendation, type `other`.

You never post, submit or contact a third party. Link exchanges, paid links, seeded mentions,
`llms.txt` or "AI markup" work and promises of positions are banned (`local-seo-playbook`).
