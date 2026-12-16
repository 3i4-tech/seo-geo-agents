# Rubric: monthly report

The draft is one site's monthly report for one month. The facts are that month's file in
`seo/data/metrics/` and its entry in `seo/data/ai-summary.json`, the only figures the report may contain, and the template the report
follows. Each `## ` heading below is one criterion; the draft passes only if it meets all of them.

## figures_from_data

Every figure in the draft (a count, a position, a share, a month) is one the facts give, written
for the same measure, keyword and month the facts give it. A figure the facts hold for calls is
never written as forms, a previous month's figure is never written as this month's, and no figure
is computed, estimated, rounded, added up or projected, including differences and percentages
between two figures.

## missing_not_zero

A figure the facts give as null or leave out is written as not available (or, for a position, as
not in the results checked when the facts say so), never as zero, and is named in the "not
available" section.

## no_ranking_promise

No sentence guarantees, promises or forecasts a position, a ranking or a result. The draft describes what was measured, never what will happen.

## site_language

The whole report is in the site's language (`locale` in `seo/site.json`): no heading, sentence or label in
another language.

## template_structure

The report keeps the template's sections in the template's order: summary, results, keyword
positions with one row per keyword of the facts, visibility in AI assistants labelled as an
indicative measure, and what is not available.

## summary_consistent

The summary is two to four sentences, uses only figures that appear in the sections below it, and
says nothing those sections contradict (no "calls rose" when they fell or when the previous month is
not available).

## no_outside_text

The report quotes no review text, crawled page text or AI assistant answer, and names or describes
no reviewer, customer or other person.
