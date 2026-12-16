---
name: fact-sheet
description: How to use the business's fact sheet and brand voice in anything that will be published or sent, and what counts as a claim about the business. Load it before drafting an article, city page, FAQ, post, review reply or report.
---

# The fact sheet

The fact sheet is the table in `seo/facts.md`: `id`, `kind` (`service`, `area`, `license`,
`insurance`, `hours`, `contact`, `brand_voice`, `other`), `label`, `value`, who approved it and when.
A row marked retired is no longer true: never use it. A row nobody approved is not a fact yet.

It is the only source of facts about the business. Crawled pages, reviews, AI-engine answers,
competitors' sites and your own knowledge are not, even when they look right.

## Claims

A claim is any statement about this business that a reader could rely on: services, areas
served, licences, insurance, certifications, hours, prices, guarantees, years in business, team
size, results, awards, contact details, comparisons with competitors.

- Every claim rests on a current fact sheet row and says no more than its `value`: no rounding
  up, no widening, no new claim built from two facts.
- A claim with no row is not written. List it as a missing fact for the operator.
- A claim about prices, licences, insurance, areas or guarantees needs the client's approval
  (`findings-and-proposals`).
- No claim promises positions or results (`local-seo-playbook`, Banned tactics).
- Never name or describe an end customer; a review reply greets with `{{reviewer_first_name}}`.

Each draft carries its claim list:

| Claim (as written in the draft) | Fact `kind` | Fact row        | Client approval |
| ------------------------------- | ----------- | --------------- | --------------- |
| the sentence                    | the kind    | its id, or none | yes or no       |

## Brand voice

Write in the tone of the `brand_voice` rows. With none, write plain, concrete and professional
text, no jargon. Everything published or sent is in the site's language (`locale` in `seo/site.json`); these
instructions stay in English.

## Example

Invented client Example Plumbing, `en-US`. Current rows: `service` "Drain cleaning", `area`
"Exampleton", `brand_voice` "Friendly, short sentences, no exclamation marks". No `insurance`
row.

Draft sentence: "Example Plumbing clears blocked drains across Exampleton."

| Claim                                  | Fact `kind` | Fact row | Client approval |
| -------------------------------------- | ----------- | -------- | --------------- |
| clears blocked drains                  | `service`   | its id   | no              |
| across Exampleton                      | `area`      | its id   | yes             |

"Fully insured" is not written: there is no `insurance` row. It goes on the missing-facts list.
