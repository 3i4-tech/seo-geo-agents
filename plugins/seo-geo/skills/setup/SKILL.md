---
name: setup
description: Set up SEO/GEO work in this repository - creates the seo/ folder with the site's facts, keywords and AI-engine questions. Use once per site, or to fill in what is missing later.
disable-model-invocation: true
---

# Set up seo/

Create the files the other skills and agents read. Run it in the repository of the site, so that
proposals can name real files; an empty folder works for a site whose code you do not have.

1. **Look first.** If `seo/site.json` exists, read it and `seo/facts.md`, fill in only what is
   missing and never overwrite an answer. Check `node --version`: the two commands need Node 22.1 or
   newer.
2. **Find what you can.** Take the site's name, URL, language, services, areas and contact details
   from the repository's own pages and structured data. Never open an `.env` file.
3. **Ask for the rest** in one round, showing what you found so the user only corrects it: the URL,
   the locale (`en-US`, `es-ES`), the main city and service, up to 20 keywords, up to 20 competitors
   (names or domains), up to ten questions customers ask an AI assistant. A keyword list, the
   competitors and the questions may stay empty.
4. **Write `seo/site.json`:**

   ```json
   {
     "name": "Example Plumbing LLC",
     "base_url": "https://example-plumbing.test/",
     "locale": "en-US",
     "market": { "city": "Exampleton", "service": "drain cleaning" },
     "keywords": [],
     "competitors": [],
     "questions": [],
     "key_pages": []
   }
   ```

   With `questions` empty, ten built-in questions are asked (English and Spanish). `key_pages` are
   full URLs.
5. **Write `seo/facts.md`**, one row per fact, with what you found:

   ```markdown
   | id | kind | label | value | approved by | approved on |
   | --- | --- | --- | --- | --- | --- |
   | f1 | service | Drain cleaning | Residential and commercial | | |
   ```

   Leave "approved by" empty: a fact counts only once a person confirms it. Show the table, ask who
   confirms which rows, and fill in that name and today's date for those rows only.
6. **Create** `seo/data/metrics/`, `seo/findings/`, `seo/proposals/`, `seo/drafts/` and
   `seo/reports/`, each with a `.gitkeep`. Check that the site's build does not publish `seo/`; if it
   would, say so and how to exclude it. Suggest ignoring `seo/` in git when the repository is public.
7. **Finish** with what is missing and the next step: `/seo-geo:monthly-run`. Mention the optional
   inputs: Search Console, Bing and speed exports in `seo/data/` (`technical-audit` lists the
   names), `seo/data/rankings.csv` (`local-keywords`), `seo/data/metrics/<YYYY-MM>.json`
   (`monthly-report`), and AI-engine keys in the environment (`seo-ai-check --help`). Never ask for
   a key in chat and never write one to a file.
