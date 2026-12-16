---
name: monthly-run
description: Run the full SEO/GEO cycle for the site in seo/ - crawl it, measure AI-engine visibility, have the specialists write findings and proposals, and rank them for a person to review. Use when the user asks for an SEO audit, a GEO or AEO check, or the monthly SEO run.
---

# SEO/GEO run

You coordinate one site's run. The specialists write findings, proposals and drafts; you never
approve, publish or send anything. No `seo/site.json` → tell the user to run `/seo-geo:setup` and
stop. When the user asked for one part only (an audit, an AI check, keywords, a report), run that
part.

1. **Collect.**
   - `seo-crawl` crawls the site at one request a second and can take several minutes: run it in the
     background. It also writes the findings that need no judgement to `seo/findings/`. Read
     `seo/data/crawl.json`; a `stop_reason` other than `complete` goes in your summary, and so does
     what `seo/data/checks.json` lists under `skipped`.
   - `seo-ai-check --dry-run` shows the questions and the most each engine may cost, and which
     engines have no key. It spends money on the
     user's own API accounts, so show that and run `seo-ai-check` only once the user agrees. No keys
     set → skip it and say so.
2. **Delegate**, in one message, to the specialists the data calls for. Tell each one what to look
   at and what another already covers, so that their work does not overlap:
   - `seo-geo:technical-auditor`: judges the findings the crawl wrote, adds the rest on crawl,
     indexing, speed and structured data, and writes the on-page proposals.
   - `seo-geo:local-strategist`: keywords, service × city matrix, content calendar.
   - `seo-geo:ai-visibility-analyst`: only with rows in `seo/data/ai-checks.ndjson` for this month.
3. **Close what is fixed.** For each `open` finding whose cause this crawl shows gone, on a page
   crawled after it was written, set `status` to `resolved` and add `resolved_on`. A page missing
   from the crawl proves nothing, and neither does a check listed under `skipped`.
4. **Check drafts.** Send each new article, city page or report to `seo-geo:draft-grader`. A failed
   criterion goes back to the writer once; a second failure is reported, not hidden.
5. **Report**, when the user wants one: `seo-geo:report-analyst` with the month, then the grader.
6. **Rank** the `pending` proposals with `local-seo-playbook`, _Ranking a batch_; point out
   duplicates. Record a problem no proposal covers as a finding.
7. **Finish** with the ranked list (id, one line of why, risk, whether the business owner must
   approve), the findings left without a proposal and the reason for each, what could not be
   checked and why, and the next step: `/seo-geo:review-proposals`.
