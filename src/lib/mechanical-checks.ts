import { pageNoindex, sameUrl, type Crawl, type Page } from "./crawl.ts";
import { ownBusinessProperties } from "./schema-org.ts";
import type { Site } from "./site.ts";
import { isRecord } from "./util.ts";

// The checks of the playbook that need no judgement: the same crawl always gives the same findings.
// What a finding means, whether it matters on this site and how to fix it is the auditor's work.

export type Severity = "critical" | "high" | "medium" | "low" | "info";

export interface Finding {
  check_id: string;
  category: string;
  severity: Severity;
  status: "open";
  page_url: string;
  title: string;
  description: string;
  evidence: Record<string, unknown>;
  recommendation: string;
}

export interface CheckResult {
  /** By id, which is the file name without `.json`. */
  findings: Map<string, Finding>;
  /** What this crawl could not answer, and why. */
  skipped: { check_id: string; reason: string }[];
}

interface Range {
  min: number;
  max: number;
  margin: number;
}

// Display guidance, not a rule: Google publishes no length limit for either one and cuts what does
// not fit the space. A length a few characters past the range changes nothing worth a person's
// time, so a finding needs more than `margin` characters of difference.
export const TITLE_LENGTH: Range = { min: 30, max: 60, margin: 5 };
export const DESCRIPTION_LENGTH: Range = { min: 70, max: 155, margin: 10 };

export const MAX_CLICKS = 3;
const MAX_LISTED = 20;
// File systems refuse a name over 255 bytes.
const MAX_KEY_LENGTH = 200;
const BUSINESS_PROPERTIES = ["name", "url", "logo", "telephone", "address", "sameAs"];
const OPEN_GRAPH = ["og:title", "og:type", "og:image", "og:url"];
const RANK: Severity[] = ["critical", "high", "medium", "low", "info"];
const UNREAD = new Set([
  "timeout",
  "network",
  "blocked",
  "too_large",
  "too_deep",
  "parse_failed",
  "redirect_limit",
]);

/** `home`, or the path in lower case with every character outside a-z0-9 as `-`. */
export function pageKey(url: string, home: string): string {
  if (sameUrl(url, home)) return "home";
  const key = new URL(url).pathname
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "-")
    .replace(/^-+/, "")
    .slice(0, MAX_KEY_LENGTH)
    .replace(/-+$/, "");
  return key === "" ? "home" : key;
}

const isBlank = (text: string | null): boolean => text === null || text.trim() === "";

const isOk = (page: Page): boolean =>
  page.status_code !== null && page.status_code >= 200 && page.status_code <= 299;

// Almost no served text and no heading: the browser probably builds the page (T07), so what the
// HTML lacks says nothing about the page a visitor gets.
const isShell = (page: Page): boolean =>
  page.headings.length === 0 && page.word_count !== null && page.word_count < 20;

const outOfRange = (length: number | null, { min, max, margin }: Range): boolean =>
  length !== null && length > 0 && (length < min - margin || length > max + margin);

/** One cause seen on a page. The causes of one check on one page make one finding. */
interface Cause {
  check: string;
  severity: Severity;
  category?: string;
  title: string;
  why: string;
  fix: string;
  evidence?: Record<string, unknown>;
}

const languagePairs = (pages: readonly Page[]): ((a: Page, b: Page) => boolean) => {
  const links = new Map(pages.map((p) => [p.url, new Set(p.hreflang.map((h) => h.href))]));
  return (a, b) => links.get(a.url)?.has(b.url) === true || links.get(b.url)?.has(a.url) === true;
};

function groupBy(pages: readonly Page[], key: (page: Page) => string | null): Map<string, Page[]> {
  const groups = new Map<string, Page[]>();
  for (const page of pages) {
    const value = key(page);
    if (value === null || value.trim() === "") continue;
    const group = groups.get(value);
    if (group === undefined) groups.set(value, [page]);
    else group.push(page);
  }
  return groups;
}

function textCauses(
  what: { check: string; name: string; range: Range; missing: Severity; duplicate: Severity },
  text: string | null,
  length: number | null,
  twins: readonly Page[],
): Cause[] {
  const { check, name, range } = what;
  if (isBlank(text))
    return [
      {
        check: `${check}_missing`,
        severity: what.missing,
        title: `Page has no ${name}`,
        why: `The served HTML has no ${name}, or an empty one, so search engines have to make one up.`,
        fix: `Write a ${name} about this page's own content.`,
      },
    ];
  const causes: Cause[] = [];
  if (twins.length > 0)
    causes.push({
      check: `${check}_duplicate`,
      severity: what.duplicate,
      title: `Page shares its ${name} with ${String(twins.length)} other page(s)`,
      why: `The same ${name} is on other indexable pages that are not language versions of this one, so search results do not tell them apart.`,
      fix: `Write a ${name} that says what only this page holds.`,
      evidence: { duplicate_of: twins.slice(0, MAX_LISTED).map((p) => p.url) },
    });
  if (outOfRange(length, range)) {
    const long = length !== null && length > range.max;
    causes.push({
      check: `${check}_length`,
      severity: "low",
      title: `${name[0]?.toUpperCase() ?? ""}${name.slice(1)} is ${long ? "long" : "short"}: ${String(length)} characters`,
      why: `The guidance is ${String(range.min)} to ${String(range.max)} characters, and this is more than ${String(range.margin)} past it. ${
        long
          ? "Search results may cut the end."
          : "It leaves room unused that could say what the page offers."
      } This is display guidance: Google publishes no length limit.`,
      fix: long
        ? "Put the important words first and tighten the wording; never drop a place, a service or another meaningful word only to fit a length."
        : "Say more about what the page offers, from what it already shows.",
    });
  }
  return causes;
}

function headingCauses(page: Page): Cause[] {
  const count = page.headings.filter((h) => h.level === 1).length;
  if (count === 0)
    return [
      {
        check: "content.h1_missing",
        severity: "medium",
        category: "content",
        title: "Page has no H1",
        why: "No level 1 heading in the served HTML says what the page is about.",
        fix: "Make the page's main visible heading its H1.",
      },
    ];
  if (count === 1) return [];
  return [
    {
      check: "content.h1_repeated",
      severity: "low",
      title: `Page has ${String(count)} H1 headings`,
      why: "Several level 1 headings leave the main topic of the page unclear.",
      fix: "Keep the heading that names the page as the H1 and lower the others.",
    },
  ];
}

// Language, optional script and optional region, as Google reads them. UK and EU are not regions.
const HREFLANG = /^(x-default|[a-z]{2,3}(-[a-z]{4})?(-(?!(uk|eu)$)([a-z]{2}|\d{3}))?)$/i;

function hreflangProblems(page: Page, byUrl: ReadonlyMap<string, Page>): Record<string, unknown> {
  if (page.hreflang.length === 0) return {};
  const problems: Record<string, unknown> = {};
  const add = (name: string, values: string[]) => {
    if (values.length > 0) problems[name] = [...new Set(values)].slice(0, MAX_LISTED);
  };
  add(
    "invalid_codes",
    page.hreflang.filter(({ lang }) => !HREFLANG.test(lang)).map(({ lang }) => lang),
  );
  const targets = new Map<string, Set<string>>();
  for (const { lang, href } of page.hreflang)
    targets.set(lang.toLowerCase(), (targets.get(lang.toLowerCase()) ?? new Set()).add(href));
  add(
    "codes_with_several_urls",
    [...targets].filter(([, urls]) => urls.size > 1).map(([lang]) => lang),
  );
  if (!page.hreflang.some(({ href }) => href === page.url)) problems.no_self_reference = true;
  const others = page.hreflang.filter(({ href }) => href !== page.url).map(({ href }) => href);
  add(
    "not_indexable",
    others.filter((href) => byUrl.get(href)?.indexable === false),
  );
  add(
    "no_return_link",
    others.filter((href) => {
      const other = byUrl.get(href);
      return other?.indexable === true && !other.hreflang.some((back) => back.href === page.url);
    }),
  );
  return problems;
}

function whyNotIndexable(page: Page): string {
  if (page.outcome === "disallowed") return "disallowed by robots.txt";
  if (page.status_code !== null && !isOk(page)) return `status ${String(page.status_code)}`;
  if (pageNoindex(page)) return "noindex";
  return "canonical to another URL";
}

export function mechanicalChecks(site: Site, crawl: Crawl): CheckResult {
  const { pages, summary } = crawl;
  const findings: CheckResult["findings"] = new Map();
  const skipped: CheckResult["skipped"] = [];
  const skip = (check_id: string, reason: string) => skipped.push({ check_id, reason });
  const byUrl = new Map(pages.map((p) => [p.url, p]));
  const start = byUrl.get(summary.base_url);
  const home = start?.outcome === "redirected" ? byUrl.get(start.final_url ?? "") : start;
  const homeUrl = home?.url ?? summary.base_url;

  const add = (
    checkId: string,
    category: string,
    page: Page,
    causes: readonly Cause[],
    seen: Record<string, unknown> = {},
    scope: "page" | "site" = "page",
  ) => {
    const [main] = causes.toSorted((a, b) => RANK.indexOf(a.severity) - RANK.indexOf(b.severity));
    if (main === undefined) return;
    const check = checkId.toLowerCase();
    const id = scope === "site" ? check : `${check}--${pageKey(page.url, homeUrl)}`;
    const taken = findings.get(id);
    if (taken !== undefined) {
      // Two URLs that differ only in case or punctuation share a file name.
      const also = (taken.evidence.also_on ?? []) as string[];
      taken.evidence.also_on = [...also, page.url];
      return;
    }
    findings.set(id, {
      check_id: checkId,
      category: main.category ?? category,
      severity: main.severity,
      status: "open",
      page_url: page.url,
      title: main.title,
      description: [main, ...causes.filter((c) => c !== main)].map((c) => c.why).join(" "),
      evidence: {
        checks: causes.map((c) => c.check),
        ...seen,
        ...Object.assign({}, ...causes.map((c) => c.evidence ?? {})),
        crawled_at: page.crawled_at,
      },
      recommendation: main.fix,
    });
  };

  const indexable = pages.filter((p) => p.indexable === true);
  const readable = indexable.filter((p) => !isShell(p));
  const shells = indexable.length - readable.length;
  if (shells > 0)
    for (const check of ["M01", "M02", "M03", "M04"])
      skip(
        check,
        `${String(shells)} page(s) served almost no text and no heading; they may be rendered in the browser (T07)`,
      );

  const translations = languagePairs(indexable);
  const titles = groupBy(readable, (p) => p.title);
  const descriptions = groupBy(readable, (p) => p.meta_description);
  const twinsOf = (page: Page, group: readonly Page[] = []) =>
    group.filter((other) => other !== page && !translations(page, other));

  for (const page of readable) {
    add(
      "M01",
      "metadata",
      page,
      textCauses(
        {
          check: "meta.title",
          name: "title",
          range: TITLE_LENGTH,
          missing: "high",
          duplicate: "medium",
        },
        page.title,
        page.title_length,
        twinsOf(page, titles.get(page.title ?? "")),
      ),
      { title: page.title, title_length: page.title_length },
    );
    add(
      "M02",
      "metadata",
      page,
      textCauses(
        {
          check: "meta.description",
          name: "meta description",
          range: DESCRIPTION_LENGTH,
          missing: "medium",
          duplicate: "low",
        },
        page.meta_description,
        page.meta_description_length,
        twinsOf(page, descriptions.get(page.meta_description ?? "")),
      ),
      {
        meta_description: page.meta_description,
        meta_description_length: page.meta_description_length,
      },
    );
    add("M03", "metadata", page, headingCauses(page), {
      h1_count: page.headings.filter((h) => h.level === 1).length,
      word_count: page.word_count,
    });
    const missingTags = [
      ...OPEN_GRAPH.filter((name) => isBlank(page.open_graph[name] ?? null)),
      ...(isBlank(page.twitter["twitter:card"] ?? null) ? ["twitter:card"] : []),
    ];
    if (missingTags.length > 0)
      add("M04", "metadata", page, [
        {
          check: "meta.social_tags_missing",
          severity: "low",
          title: "Page lacks Open Graph or Twitter card tags",
          why: "Without these tags, a shared link shows whatever each app picks from the page. They do not affect ranking.",
          fix: "Add the missing tags where the site builds the head of its pages.",
          evidence: { missing: missingTags },
        },
      ]);
    const hreflang = hreflangProblems(page, byUrl);
    if (Object.keys(hreflang).length > 0)
      add("T10", "indexation", page, [
        {
          check: "hreflang.incorrect",
          severity: "low",
          title: "hreflang links of the page are incorrect",
          why: "Search engines ignore an hreflang link with a wrong code, a target that cannot be indexed or no link back. Only the served HTML was read, not hreflang in a sitemap or a header.",
          fix: "List every language version, the page itself included, with the same set of links on each one.",
          evidence: hreflang,
        },
      ]);
  }

  const images = new Map(crawl.images.map((row) => [row.url, row.images]));
  for (const page of indexable) {
    // A pixel of one by one or less is a tracker, not an image of the page.
    const shown = (images.get(page.url) ?? []).filter(
      (image) => image.width === null || image.height === null || image.width * image.height > 1,
    );
    const noAlt = shown.filter((image) => image.alt === null);
    const noSize = shown.filter((image) => image.width === null || image.height === null);
    const causes: Cause[] = [];
    const listed = (found: typeof shown) => ({
      count: found.length,
      src: [...new Set(found.map((image) => image.src))].slice(0, MAX_LISTED),
    });
    if (noAlt.length > 0)
      causes.push({
        check: "images.alt_missing",
        severity: "low",
        title: `${String(noAlt.length)} image(s) without an alt attribute`,
        why: "An image without an alt attribute says nothing to a screen reader or an image search. An empty alt is right for a decorative image and is not counted.",
        fix: "Describe each image in its alt, or leave the alt empty when the image is decorative.",
        evidence: { without_alt: listed(noAlt) },
      });
    if (noSize.length > 0)
      causes.push({
        check: "images.size_missing",
        severity: "low",
        title: `${String(noSize.length)} image(s) without width and height`,
        why: "Without both attributes the page may move while the image loads, unless the CSS already reserves its space; the crawl does not read CSS.",
        fix: "Set width and height to the image's own size, or confirm that the CSS reserves the space.",
        evidence: { without_size: listed(noSize) },
      });
    add("P02", "images", page, causes, { image_count: page.image_count });
  }

  for (const page of pages) {
    // A refusal of the crawler itself is a gap in the data (T11), not a broken page.
    if (page.status_code !== null && page.status_code >= 400 && page.outcome !== "blocked") {
      const from = [...new Set(crawl.links.filter((l) => l.to === page.url).map((l) => l.from))];
      add("T03", "crawlability", page, [
        {
          check: "page.http_error",
          severity: "high",
          title: `Page answers ${String(page.status_code)}`,
          why: "Visitors and crawlers that follow a link or the sitemap to this address get an error.",
          fix: "Restore the page, redirect it to the one that replaced it, or remove the links and sitemap entry that lead to it.",
          evidence: {
            status_code: page.status_code,
            linked_from: from.slice(0, MAX_LISTED),
            in_sitemap: page.in_sitemap,
          },
        },
      ]);
    }
    const noindex = pageNoindex(page);
    if (isOk(page) && !noindex && page.canonical !== null && !sameUrl(page.canonical, page.url))
      add("T09", "indexation", page, [
        {
          check: "page.canonical_elsewhere",
          severity: "medium",
          title: "Canonical points to another URL",
          why: "The page asks search engines to index another address instead of this one. That is right for a copy and wrong for a page of its own.",
          fix: "Point the canonical at the page itself, unless it is a copy of the other one.",
          evidence: { canonical: page.canonical, in_sitemap: page.in_sitemap },
        },
      ]);
    const key =
      page === home ||
      (Array.isArray(site.key_pages) &&
        site.key_pages.some((url) => typeof url === "string" && sameUrl(url, page.url)));
    if (noindex && isOk(page) && key)
      add("T05", "indexation", page, [
        {
          check: "page.noindex_on_key_page",
          severity: "high",
          title: "Key page is marked noindex",
          why: "The home page and the key pages of seo/site.json are meant to be found, and this one asks search engines to leave it out.",
          fix: "Remove the noindex from the robots meta tag or the X-Robots-Tag header that sets it.",
          evidence: { robots_meta: page.robots_meta, x_robots_tag: page.x_robots_tag },
        },
      ]);
  }

  const listedWrong = pages.filter((p) => p.in_sitemap && p.indexable === false);
  if (listedWrong.length > 0)
    add(
      "T02",
      "indexation",
      { ...(home ?? (pages[0] as Page)), url: homeUrl },
      [
        {
          check: "sitemap.not_indexable",
          severity: "high",
          title: `Sitemap lists ${String(listedWrong.length)} URL(s) that cannot be indexed`,
          why: "A sitemap should list only addresses that answer 200, allow indexing and are their own canonical.",
          fix: "Remove these URLs from the sitemap, or fix what keeps each one from being indexed.",
          evidence: {
            count: listedWrong.length,
            urls: listedWrong
              .slice(0, MAX_LISTED)
              .map((p) => ({ url: p.url, reason: whyNotIndexable(p) })),
          },
        },
      ],
      {},
      "site",
    );

  const unread = pages.filter((p) => UNREAD.has(p.outcome)).length;
  if (summary.stop_reason !== "complete")
    skip("L01", `the crawl is incomplete (${summary.stop_reason}): a missing link proves nothing`);
  else if (unread > 0)
    skip("L01", `${String(unread)} page(s) could not be read, and their links are unknown`);
  else if (!crawl.links.some((l) => l.from === homeUrl && l.to !== homeUrl))
    skip("L01", "the home page served no links; its navigation may need JavaScript (T07, T08)");
  else
    for (const page of indexable) {
      const clicks = page.clicks_from_home;
      if (page === home || (clicks !== null && clicks <= MAX_CLICKS)) continue;
      add("L01", "internal_linking", page, [
        {
          check: clicks === null ? "links.orphan" : "links.deep",
          severity: "medium",
          title:
            clicks === null
              ? "No link path leads from the home page to this page"
              : `Page is ${String(clicks)} clicks from the home page`,
          why:
            clicks === null
              ? "Visitors who browse the site never reach it: the crawler knows it from the sitemap, the key pages or a page that is itself unreachable."
              : `Pages more than ${String(MAX_CLICKS)} clicks away are harder to find for visitors and crawlers.`,
          fix: "Link to it from a related page that is closer to the home page.",
          evidence: {
            inlinks: page.inlinks,
            clicks_from_home: clicks,
            in_sitemap: page.in_sitemap,
          },
        },
      ]);
    }

  for (const { url, json_ld } of crawl.structuredData) {
    const page = byUrl.get(url);
    const invalid = json_ld.flatMap((block, i) =>
      isRecord(block) && block.invalid === "not_json" ? [i + 1] : [],
    );
    if (page?.indexable === true && invalid.length > 0)
      add("S06", "structured_data", page, [
        {
          check: "structured_data.invalid_json",
          severity: "medium",
          title: `${String(invalid.length)} JSON-LD block(s) are not valid JSON`,
          why: "Search engines discard a block they cannot parse, with everything it says.",
          fix: "Fix the syntax of the block, or build it with a JSON serialiser.",
          evidence: { invalid_blocks: invalid, blocks: json_ld.length },
        },
      ]);
  }

  if (home === undefined || !isOk(home) || home.word_count === null)
    skip("S01", "the home page could not be read");
  else if (isShell(home))
    skip("S01", "the home page served almost no text; its markup may need JavaScript (T07)");
  else {
    const blocks = crawl.structuredData.find((row) => row.url === home.url)?.json_ld ?? [];
    const has = ownBusinessProperties(blocks);
    const missing = BUSINESS_PROPERTIES.filter((property) => has?.has(property) !== true);
    if (has === null && blocks.some((block) => isRecord(block) && "invalid" in block))
      skip("S01", "a JSON-LD block of the home page could not be read and may hold the business");
    else if (missing.length > 0)
      add(
        "S01",
        "structured_data",
        home,
        [
          {
            check: has === null ? "structured_data.no_business" : "structured_data.incomplete",
            severity: "medium",
            title:
              has === null
                ? "Home page has no Organization or LocalBusiness markup"
                : `Business markup on the home page lacks ${missing.join(", ")}`,
            why: "This markup tells search engines which business the site belongs to. sameAs links it to the business's profiles elsewhere.",
            fix: "Add the properties for which seo/facts.md has an approved fact, and ask the business for the others.",
            evidence: { missing, json_ld_types: home.json_ld_types },
          },
        ],
        {},
        "site",
      );
  }
  return { findings, skipped };
}
