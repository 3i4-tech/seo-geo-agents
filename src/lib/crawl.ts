import { setTimeout as delay } from "node:timers/promises";
import {
  cleanText,
  extractPageFacts,
  PageTooComplex,
  type Alternate,
  type Heading,
  type Image,
} from "./html-page.ts";
import {
  CRAWLER_ROBOTS_TOKEN,
  decodeBody,
  getFollowingRedirects,
  httpGet,
  isBlocked,
  type Fetched,
  type Get,
  type Hop,
} from "./http-get.ts";
import {
  crawlDelayFor,
  readRobotsTxt,
  robotsMatcher,
  ROBOTS_TXT_MAX_BYTES,
  rulesFor,
  type RobotsTxt,
} from "./robots-txt.ts";
import type { Site } from "./site.ts";
import { readSitemaps, type SitemapFile } from "./sitemap.ts";
import { UsageError } from "./util.ts";

export interface Page {
  url: string;
  in_sitemap: boolean;
  outcome: string;
  status_code: number | null;
  redirects: Hop[];
  final_url: string | null;
  title: string | null;
  title_length: number | null;
  meta_description: string | null;
  meta_description_length: number | null;
  robots_meta: string | null;
  x_robots_tag: string | null;
  canonical: string | null;
  indexable: boolean | null;
  hreflang: Alternate[];
  open_graph: Record<string, string>;
  twitter: Record<string, string>;
  image_count: number;
  headings: Heading[];
  word_count: number | null;
  json_ld_types: string[];
  external_links: number;
  inlinks: number;
  clicks_from_home: number | null;
  crawled_at: string;
}

export interface PageLink {
  from: string;
  to: string;
  text: string;
}

export interface Crawl {
  summary: {
    base_url: string;
    started_at: string;
    finished_at: string;
    stop_reason: string;
    stopped_at: { url: string; status: number | null } | null;
    pages_fetched: number;
    robots: {
      status: "parsed" | "missing";
      http_status: number;
      sitemaps: string[];
      home_allowed_for: Record<string, boolean>;
    };
    sitemap_files: SitemapFile[];
    sitemap_url_count: number;
  };
  pages: Page[];
  links: PageLink[];
  structuredData: { url: string; json_ld: unknown[] }[];
  images: { url: string; images: Image[] }[];
}

export interface CrawlOptions {
  maxPages: number;
  spacingMs: number;
  budgetMs: number;
  requestTimeoutMs: number;
  onPage?: (page: Page, fetched: number) => void;
}

const HTML = /^\s*(text\/html|application\/xhtml\+xml)\b/i;
const NOINDEX = /(^|[\s,])(noindex|none)($|[\s,])/i;
const MAX_URL_LENGTH = 2_048;
const MAX_HEADER_LENGTH = 500;
const MAX_QUEUED = 5_000;
const MAX_PAGE_BYTES = 5 * 1024 * 1024;
const CRAWL_DELAY_CAP_MS = 10_000;
const WATCHED_CRAWLERS = [
  "Googlebot",
  "Bingbot",
  "OAI-SearchBot",
  "ChatGPT-User",
  "GPTBot",
  "Claude-SearchBot",
  "Claude-User",
  "ClaudeBot",
  "PerplexityBot",
  "Google-Extended",
];

// Rules with a value of their own: "max-image-preview: none" is not "none", nor a crawler's name.
const VALUED_RULE = /\b(unavailable_after|max-(snippet|image-preview|video-preview))\s*:[^,]*/gi;
const hasNoindex = (rules: string): boolean => NOINDEX.test(rules.replace(VALUED_RULE, ""));

// The header may address one crawler ("otherbot: noindex"); the rules after a name are that
// crawler's. Only what applies to every crawler or to Googlebot makes a page not indexable.
export function headerNoindex(header: string | null): boolean {
  let applies = true;
  for (const part of (header ?? "").replace(VALUED_RULE, "").split(",")) {
    const named = /^\s*([\w-]+)\s*:(.*)$/s.exec(part);
    if (named !== null) applies = named[1]?.toLowerCase() === "googlebot";
    if (applies && NOINDEX.test(named?.[2] ?? part)) return true;
  }
  return false;
}

export const pageNoindex = (page: Pick<Page, "robots_meta" | "x_robots_tag">): boolean =>
  hasNoindex(page.robots_meta ?? "") || headerNoindex(page.x_robots_tag);

const normalize = (href: string, from: string): URL | null => {
  const url = URL.parse(href, from);
  if (url === null || (url.protocol !== "http:" && url.protocol !== "https:")) return null;
  url.hash = "";
  return url;
};

// Same form Postgres char_length gives: characters, not UTF-16 units.
const charLength = (text: string | null): number | null =>
  text === null ? null : [...text].length;

export const sameUrl = (canonical: string, url: string): boolean =>
  normalize(canonical, url)?.href === normalize(url, url)?.href;

function jsonLdTypes(blocks: readonly unknown[]): string[] {
  const types = new Set<string>();
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) return value.forEach(walk);
    if (typeof value !== "object" || value === null) return;
    const type = (value as Record<string, unknown>)["@type"];
    for (const name of Array.isArray(type) ? type : [type])
      if (typeof name === "string") types.add(name.slice(0, 80));
    Object.values(value).forEach(walk);
  };
  walk(blocks);
  return [...types].sort();
}

function clicksFromHome(
  home: string,
  links: readonly PageLink[],
  reaches: (url: string) => string[],
): Map<string, number> {
  const out = new Map<string, string[]>();
  for (const { from, to } of links) out.set(from, [...(out.get(from) ?? []), ...reaches(to)]);
  const queue = reaches(home);
  const clicks = new Map(queue.map((url) => [url, 0]));
  for (let url = queue.shift(); url !== undefined; url = queue.shift())
    for (const to of out.get(url) ?? []) {
      if (clicks.has(to)) continue;
      clicks.set(to, (clicks.get(url) ?? 0) + 1);
      queue.push(to);
    }
  return clicks;
}

export async function crawl(site: Site, options: CrawlOptions): Promise<Crawl> {
  const base = new URL(site.base_url);
  const prefix = base.pathname.replace(/\/+$/, "");
  const inScope = (url: URL) =>
    url.href.length <= MAX_URL_LENGTH &&
    url.origin === base.origin &&
    (prefix === "" || url.pathname === prefix || url.pathname.startsWith(`${prefix}/`));
  const keyPages = site.key_pages ?? [];
  if (!Array.isArray(keyPages) || !keyPages.every((p) => typeof p === "string"))
    throw new UsageError("invalid_key_pages", "key_pages is not a list of URLs");

  const startedAt = Date.now();
  const deadline = startedAt + options.budgetMs;
  let spacingMs = options.spacingMs;
  let lastStart = -Infinity;
  const paced = async <R>(call: (signal: AbortSignal) => Promise<R>): Promise<R> => {
    const wait = lastStart + spacingMs - Date.now();
    if (wait > 0) await delay(wait);
    lastStart = Date.now();
    return call(AbortSignal.timeout(options.requestTimeoutMs * 2));
  };
  const getter =
    (maxBytes: number, accept: string, wantsBody: (type: string | null) => boolean): Get =>
    (url) =>
      httpGet(paced, url, { accept, maxBytes, timeoutMs: options.requestTimeoutMs, wantsBody });
  const getPage = getter(MAX_PAGE_BYTES, "text/html, application/xhtml+xml", (type) =>
    HTML.test(type ?? ""),
  );

  const robots = await readRobotsTxt(
    getter(ROBOTS_TXT_MAX_BYTES, "text/plain", () => true),
    base.origin,
  );
  if (robots.status !== "parsed" && robots.status !== "missing")
    throw new UsageError(
      `robots_${robots.status}`,
      `robots.txt is ${robots.status} (HTTP ${String(robots.httpStatus)}); nothing was crawled`,
    );
  const rules: RobotsTxt = robots.robots;
  const allowed = robotsMatcher(rulesFor(rules, CRAWLER_ROBOTS_TOKEN));
  const askedDelay = Math.ceil((crawlDelayFor(rules, CRAWLER_ROBOTS_TOKEN) ?? 0) * 1_000);
  spacingMs = Math.max(spacingMs, Math.min(askedDelay, CRAWL_DELAY_CAP_MS));

  const pages: Page[] = [];
  const links: PageLink[] = [];
  const structuredData: Crawl["structuredData"] = [];
  const images: Crawl["images"] = [];
  let fetched = 0;
  let sitemapFiles: SitemapFile[] = [];
  let sitemapUrlCount = 0;

  const finish = (stopReason: string, at: Fetched | null = null): Crawl => {
    // A link also reaches the page its redirect ends at, and one with a query string the page
    // without it, which is the one the crawler reads.
    const redirects = new Map(
      pages.filter((p) => p.outcome === "redirected").map((p) => [p.url, p.final_url ?? p.url]),
    );
    const reaches = (to: string): string[] => {
      const plain = to.replace(/\?.*$/s, "");
      return [...new Set([to, plain, redirects.get(plain) ?? plain])];
    };
    const inlinks = new Map<string, Set<string>>();
    for (const { from, to } of links)
      for (const url of reaches(to))
        if (from !== url) inlinks.set(url, (inlinks.get(url) ?? new Set()).add(from));
    const clicks = clicksFromHome(base.href, links, reaches);
    for (const page of pages) {
      page.inlinks = inlinks.get(page.url)?.size ?? 0;
      page.clicks_from_home = clicks.get(page.url) ?? null;
    }
    return {
      summary: {
        base_url: base.href,
        started_at: new Date(startedAt).toISOString(),
        finished_at: new Date().toISOString(),
        stop_reason: stopReason,
        stopped_at: at === null ? null : { url: at.url, status: at.status },
        pages_fetched: fetched,
        robots: {
          status: robots.status,
          http_status: robots.httpStatus,
          sitemaps: rules.sitemaps,
          home_allowed_for: Object.fromEntries(
            WATCHED_CRAWLERS.map((name) => [name, robotsMatcher(rulesFor(rules, name))(base)]),
          ),
        },
        sitemap_files: sitemapFiles,
        sitemap_url_count: sitemapUrlCount,
      },
      pages,
      links,
      structuredData,
      images,
    };
  };

  const sitemaps = await readSitemaps(
    getter(MAX_PAGE_BYTES, "application/xml, text/xml", () => true),
    rules.sitemaps.length > 0 ? rules.sitemaps : [new URL("/sitemap.xml", base.origin).href],
    {
      maxFiles: 10,
      maxUrls: 10_000,
      maxBytes: MAX_PAGE_BYTES,
      allowed: (url) => url.origin === base.origin && allowed(url),
      now: Date.now,
      deadline,
    },
  );
  sitemapFiles = sitemaps.files;
  sitemapUrlCount = sitemaps.urls.length;
  if (sitemaps.blocked !== null) return finish("blocked", sitemaps.blocked);

  const inSitemap = new Set<string>();
  const queue: string[] = [];
  const seen = new Set<string>();
  let dropped = false;
  const enqueue = (url: URL | null) => {
    if (url === null || url.search !== "" || !inScope(url) || seen.has(url.href)) return;
    if (seen.size >= MAX_QUEUED) {
      dropped = true;
      return;
    }
    seen.add(url.href);
    queue.push(url.href);
  };
  enqueue(base);
  for (const url of keyPages) enqueue(normalize(url as string, base.href));
  for (const loc of sitemaps.urls) {
    const url = normalize(loc, base.href);
    if (url !== null) inSitemap.add(url.href);
    enqueue(url);
  }

  for (let url = queue.shift(); url !== undefined; url = queue.shift()) {
    if (fetched >= options.maxPages) return finish("page_cap");
    if (Date.now() >= deadline) return finish("time_budget");
    const page: Page = {
      url,
      in_sitemap: inSitemap.has(url),
      outcome: "fetched",
      status_code: null,
      redirects: [],
      final_url: null,
      title: null,
      title_length: null,
      meta_description: null,
      meta_description_length: null,
      robots_meta: null,
      x_robots_tag: null,
      canonical: null,
      indexable: null,
      hreflang: [],
      open_graph: {},
      twitter: {},
      image_count: 0,
      headings: [],
      word_count: null,
      json_ld_types: [],
      external_links: 0,
      inlinks: 0,
      clicks_from_home: null,
      crawled_at: new Date().toISOString(),
    };
    pages.push(page);
    if (!allowed(new URL(url))) {
      page.outcome = "disallowed";
      page.indexable = false;
      continue;
    }
    fetched += 1;
    const { hops, last, stop, next } = await getFollowingRedirects(getPage, url, {
      maxHops: 5,
      allowed: (target) =>
        target.search !== "" || !inScope(target)
          ? "out_of_scope"
          : allowed(target)
            ? "ok"
            : "disallowed",
    });
    options.onPage?.(page, fetched);
    page.redirects = hops;
    page.final_url = next ?? last.url;
    page.status_code = hops[0]?.status ?? last.status;
    if (hops.length > 0) {
      // What the crawler read at the end belongs to another URL, which gets its own row.
      page.outcome = stop ?? "redirected";
      page.indexable = false;
      enqueue(normalize(page.final_url, url));
      continue;
    }
    if (last.error !== null) {
      page.outcome = last.error;
      continue;
    }
    if (isBlocked(last)) {
      page.outcome = "blocked";
      return finish("blocked", last);
    }
    const ok = last.status !== null && last.status >= 200 && last.status <= 299;
    page.x_robots_tag =
      last.xRobotsTag === null ? null : cleanText(last.xRobotsTag, MAX_HEADER_LENGTH);
    if (!ok || headerNoindex(page.x_robots_tag)) page.indexable = false;
    if (last.body === null || last.tooLarge) {
      page.outcome = last.tooLarge ? "too_large" : "not_html";
      continue;
    }
    let facts;
    try {
      facts = extractPageFacts(decodeBody(last.body, last.contentType));
    } catch (error) {
      page.outcome = error instanceof PageTooComplex ? error.code : "parse_failed";
      continue;
    }
    if (isBlocked(last, facts.title)) {
      page.outcome = "blocked";
      return finish("blocked", last);
    }
    page.title = facts.title;
    page.title_length = charLength(facts.title);
    page.meta_description = facts.metaDescription;
    page.meta_description_length = charLength(facts.metaDescription);
    page.robots_meta = facts.metaRobots;
    page.canonical = facts.canonical === null ? null : cleanText(facts.canonical, MAX_URL_LENGTH);
    page.headings = facts.headings.map((h) => ({ ...h, text: h.text.slice(0, 200) }));
    page.word_count = facts.wordCount;
    page.json_ld_types = jsonLdTypes(facts.jsonLd);
    if (ok)
      page.indexable =
        !pageNoindex(page) && (page.canonical === null || sameUrl(page.canonical, url));
    for (const { lang, href } of facts.hreflang) {
      const target = normalize(href, url);
      page.hreflang.push({ lang, href: target?.href.slice(0, MAX_URL_LENGTH) ?? href });
    }
    page.open_graph = facts.openGraph;
    page.twitter = facts.twitter;
    page.image_count = facts.imageCount;
    if (facts.images.length > 0) images.push({ url, images: facts.images });
    if (facts.jsonLd.length > 0) structuredData.push({ url, json_ld: facts.jsonLd });
    const linked = new Set<string>();
    for (const { href, text } of facts.links) {
      const link = normalize(href, url);
      if (link === null) continue;
      if (link.origin !== base.origin) {
        page.external_links += 1;
        continue;
      }
      enqueue(link);
      const key = `${link.href} ${text}`;
      if (link.href.length > MAX_URL_LENGTH || linked.has(key)) continue;
      linked.add(key);
      links.push({ from: url, to: link.href, text });
    }
  }
  return finish(dropped ? "queue_cap" : "complete");
}
