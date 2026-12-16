# seo-geo-agents

A [Claude Code](https://claude.com/claude-code) plugin for local SEO, GEO (generative engine
optimisation) and AEO (answer engine optimisation). It crawls a site, checks whether ChatGPT, Gemini,
Claude and Perplexity mention it, and has specialist agents write findings and proposals as files in
your repository. **The agents only propose: nothing changes on the site until you approve it.**

**See it on real sites:** [we audited two live sites](https://www.3i4tech.com/blog/claude-code-seo-plugin)
and wrote down what it found, what it got wrong and what it cost. También
[en español](https://www.3i4tech.com/es/blog/skills-seo-claude-code).

## Install

```bash
claude plugin marketplace add 3i4-tech/seo-geo-agents
claude plugin install seo-geo@seo-geo-agents
```

Add `--scope project` to both commands to declare it in the repository's `.claude/settings.json`, so
that everyone who works there gets it. You need Node.js 22.1 or newer. There is nothing else to install. It is made for Claude Code;
claude.ai does not load plugins that ship commands.

## Adopt it in a project

Open Claude Code in the site's repository and run:

```
/seo-geo:setup
```

It reads what it can from your code, asks for the rest, and creates `seo/`:

| File | What it holds |
| --- | --- |
| `seo/site.json` | URL, language, city and service, keywords, competitors, questions for the AI engines |
| `seo/facts.md` | What is true about the business, confirmed by a person. No draft may claim anything else |
| `seo/data/` | What was collected: the crawl, the AI checks, your own exports |
| `seo/findings/`, `seo/proposals/` | One JSON file per problem and per proposed change |
| `seo/drafts/`, `seo/reports/` | Articles, pages and monthly reports |

Then:

| Command | What it does |
| --- | --- |
| `/seo-geo:monthly-run` | Crawl, check the AI engines, delegate to the specialists, rank the proposals |
| `/seo-geo:review-proposals` | Show you the proposals, record your decisions, apply the approved ones on a branch |

You can also just ask: "audit this site's SEO", "are we mentioned in ChatGPT?", "plan our local
keywords".

## What is inside

**Agents**

| Agent | Job |
| --- | --- |
| `technical-auditor` | Judges what the crawl found, adds the checks that need judgement, and writes the proposals |
| `local-strategist` | 15 to 20 keywords, service × city matrix, content calendar |
| `ai-visibility-analyst` | Mentions, citations and competitors per AI engine |
| `report-analyst` | The monthly report, in English or Spanish, with no invented figures |
| `draft-grader` | Grades a draft against a rubric; never rewrites it |

**Skills**: the playbook (a closed catalogue of checks, allowed tactics and banned ones), technical
audit, on-page changes, local keywords, AI visibility, fact sheet, findings and proposals, monthly
report, and draft rubrics.

**Commands**, available to Claude and usable by hand with `node plugins/seo-geo/scripts/<name>.mjs`:

- `seo-crawl` reads robots.txt, sitemaps and up to 200 pages at one request a second, and obeys
  robots.txt. It reads served HTML and runs no JavaScript. It then writes a finding for each problem
  that needs no judgement: titles, descriptions and H1s, HTTP errors, canonicals, `noindex` on key
  pages, hreflang, social tags, images, orphan pages, the sitemap and the business's structured data.
  The same crawl always gives the same findings, and one you chose to ignore stays ignored.
- `seo-ai-check` asks each AI engine that has a key your questions, with web search on. It stores
  whether the answer names you, cites you or names a competitor, and not the answer.

**Hook**: `propose-only` stops this plugin's agents from writing outside `seo/`, from approving
their own proposals and from reopening one you decided. It does not touch your other agents.

## AI engine checks cost money

`seo-ai-check` uses your own API keys, read from the environment:

```bash
export GEO_OPENAI_API_KEY=...
export GEO_GEMINI_API_KEY=...
export GEO_ANTHROPIC_API_KEY=...
export GEO_PERPLEXITY_API_KEY=...
export GEO_MAX_USD_PER_RUN=1   # cap per engine and run; this is the default
```

Set only the ones you want. `seo-ai-check --dry-run` prints the questions and an upper estimate for
every engine, or for those you name with `--engine`, says which have no key, and calls nothing. Model names and prices are in `src/lib/geo-engines.ts`: check them against the
providers' current price lists. Results are indicative, since an engine's API is not the same as its
consumer app.

## Title and description lengths

The kit aims at titles of 30 to 60 characters and descriptions of 70 to 155. That is display
guidance: Google publishes no limit. A finding needs more than a small margin (a title under 25 or
over 65, a description under 60 or over 165), and no proposal drops a place, a service or another
meaningful word only to fit a length.

## Optional data

The kit does not connect to these; drop the files in `seo/data/` and the agents use them:

- Search Console, Bing Webmaster, CrUX and PageSpeed exports (`gsc-*`, `bing-*`, `crux-*`,
  `pagespeed-*`)
- `rankings.csv`: organic and map positions from your rank tracker
- `metrics/<YYYY-MM>.json`: calls, directions, forms and reviews for the monthly report

## What it will not do

No paid links or link exchanges, no posting as a third party, no mass-produced city pages, no review
gating or incentives, no `llms.txt` or "AI markup" work, and no promise of a ranking. The playbook
says why for each one.

## Change it

To use your own version of an agent, copy it from `plugins/seo-geo/agents/` to `.claude/agents/` in
your project. To work on the plugin:

```bash
bun install
bun run typecheck
bun run test
bun run build                              # bundles src/ into plugins/seo-geo/scripts/
claude --plugin-dir plugins/seo-geo        # try it without installing
```

Commit the rebuilt `plugins/seo-geo/scripts/` with any change to `src/`.

## Licence

[MIT](LICENSE). The bundled scripts include the packages in
[THIRD_PARTY_NOTICES.md](plugins/seo-geo/THIRD_PARTY_NOTICES.md). This project is not affiliated with Anthropic, Google,
OpenAI or Perplexity.
