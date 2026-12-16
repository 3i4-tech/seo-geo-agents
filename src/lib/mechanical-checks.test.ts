import { expect, test } from "vitest";
import type { Crawl, Page } from "./crawl.ts";
import { mechanicalChecks, pageKey } from "./mechanical-checks.ts";
import type { Site } from "./site.ts";

const ORIGIN = "https://example-plumbing.test";
const site: Site = { name: "Example Plumbing", base_url: `${ORIGIN}/`, locale: "en-US" };
const business = {
  "@type": "Plumber",
  name: "Example Plumbing",
  url: ORIGIN,
  logo: "/logo.png",
  telephone: "+1 555 0100",
  address: { "@type": "PostalAddress" },
  sameAs: ["https://social.example.test/plumbing"],
};

// A page with nothing wrong, so that each test shows one fault.
const page = (path: string, over: Partial<Page> = {}): Page => ({
  url: ORIGIN + path,
  in_sitemap: true,
  outcome: "fetched",
  status_code: 200,
  redirects: [],
  final_url: ORIGIN + path,
  title: `A fitting title about the page ${path}`,
  title_length: 40,
  meta_description: `A fitting description of ${path}`,
  meta_description_length: 100,
  robots_meta: null,
  x_robots_tag: null,
  canonical: ORIGIN + path,
  indexable: true,
  hreflang: [],
  open_graph: { "og:title": "t", "og:type": "website", "og:image": "/i.png", "og:url": "u" },
  twitter: { "twitter:card": "summary" },
  image_count: 0,
  headings: [{ level: 1, text: "Heading" }],
  word_count: 400,
  json_ld_types: [],
  external_links: 0,
  inlinks: 1,
  clicks_from_home: path === "/" ? 0 : 1,
  crawled_at: "2026-12-01T09:00:00.000Z",
  ...over,
});

function check(pages: Page[], over: Partial<Crawl> = {}, stop = "complete", on = site) {
  const crawl: Crawl = {
    summary: {
      base_url: `${ORIGIN}/`,
      started_at: "",
      finished_at: "",
      stop_reason: stop,
      stopped_at: null,
      pages_fetched: pages.length,
      robots: { status: "parsed", http_status: 200, sitemaps: [], home_allowed_for: {} },
      sitemap_files: [],
      sitemap_url_count: pages.length,
    },
    pages,
    links: [{ from: `${ORIGIN}/`, to: `${ORIGIN}/a`, text: "A" }],
    structuredData: [{ url: `${ORIGIN}/`, json_ld: [business] }],
    images: [],
    ...over,
  };
  const { findings, skipped } = mechanicalChecks(on, crawl);
  return { findings, ids: [...findings.keys()], skipped: skipped.map((s) => s.check_id) };
}

const home = page("/");
const ids = (over: Partial<Page>) => check([home, page("/a", over)]).ids;

test("a healthy site has no findings", () => {
  expect(check([home, page("/a")])).toMatchObject({ ids: [], skipped: [] });
});

test("the page key follows the file-name rule", () => {
  expect(pageKey(`${ORIGIN}/`, `${ORIGIN}/`)).toBe("home");
  expect(pageKey(`${ORIGIN}/Services/Drain_Cleaning/`, `${ORIGIN}/`)).toBe(
    "services-drain-cleaning",
  );
  expect(pageKey(`${ORIGIN}/${"a".repeat(2_000)}`, `${ORIGIN}/`)).toHaveLength(200);
});

test("two URLs with one page key share a finding and neither is lost", () => {
  const fault = { title: null, title_length: null };
  const { findings } = check([home, page("/a-b", fault), page("/a/b", fault)]);
  expect(findings.get("m01--a-b")?.evidence.also_on).toEqual([`${ORIGIN}/a/b`]);
});

test("a length fires only past its margin", () => {
  for (const title_length of [25, 30, 60, 61, 65]) expect(ids({ title_length })).toEqual([]);
  for (const title_length of [24, 66]) expect(ids({ title_length })).toEqual(["m01--a"]);
  for (const meta_description_length of [60, 155, 165])
    expect(ids({ meta_description_length })).toEqual([]);
  for (const meta_description_length of [59, 166])
    expect(ids({ meta_description_length })).toEqual(["m02--a"]);
  expect(check([home, page("/a", { title_length: 66 })]).findings.get("m01--a")).toMatchObject({
    check_id: "M01",
    severity: "low",
    status: "open",
    page_url: `${ORIGIN}/a`,
    evidence: { checks: ["meta.title_length"], title_length: 66 },
  });
});

test("missing and duplicate texts, with every cause in one finding", () => {
  const missing = check([home, page("/a", { title: "", meta_description: null })]).findings;
  expect(missing.get("m01--a")).toMatchObject({ severity: "high" });
  expect(missing.get("m02--a")).toMatchObject({ severity: "medium" });
  const same = { title: "Blog", title_length: 4 };
  const { findings } = check([home, page("/a", same), page("/b", same)]);
  expect(findings.get("m01--a")).toMatchObject({
    severity: "medium",
    evidence: {
      checks: ["meta.title_duplicate", "meta.title_length"],
      duplicate_of: [`${ORIGIN}/b`],
    },
  });
  expect(findings.has("m01--b")).toBe(true);
});

test("language versions may share a title, and a third page with it is still a duplicate", () => {
  const links = [
    { lang: "en", href: `${ORIGIN}/a` },
    { lang: "es", href: `${ORIGIN}/es/a` },
  ];
  const shared = { title: "Blog of Example Plumbing, news", hreflang: links };
  expect(check([home, page("/a", shared), page("/es/a", shared)]).ids).toEqual([]);
  const third = page("/c", { title: shared.title });
  const { findings } = check([home, page("/a", shared), page("/es/a", shared), third]);
  expect(findings.get("m01--a")?.evidence.duplicate_of).toEqual([`${ORIGIN}/c`]);
});

test("H1 missing or repeated", () => {
  const h1 = { level: 1, text: "x" };
  const missing = check([home, page("/a", { headings: [{ level: 2, text: "x" }] })]).findings;
  expect(missing.get("m03--a")).toMatchObject({ severity: "medium", category: "content" });
  const repeated = check([home, page("/a", { headings: [h1, h1] })]).findings;
  expect(repeated.get("m03--a")).toMatchObject({ severity: "low", category: "metadata" });
});

test("a page probably rendered in the browser is skipped, not judged", () => {
  const shell = page("/a", { headings: [], word_count: 3, title: null, meta_description: null });
  const { ids: found, skipped } = check([home, shell]);
  expect(found).toEqual([]);
  expect(skipped).toEqual(["M01", "M02", "M03", "M04"]);
});

test("HTTP errors, canonicals, and what the sitemap should not list", () => {
  const { findings } = check([
    home,
    page("/a", { status_code: 404, indexable: false }),
    page("/b", { canonical: `${ORIGIN}/a`, indexable: false }),
    page("/c", { x_robots_tag: "noindex", canonical: `${ORIGIN}/a`, indexable: false }),
    page("/d", { outcome: "disallowed", status_code: null, indexable: false, in_sitemap: false }),
    page("/e", { outcome: "blocked", status_code: 403, indexable: null }),
  ]);
  expect([...findings.keys()].toSorted()).toEqual(["t02", "t03--a", "t09--b"]);
  expect(findings.get("t03--a")?.evidence.linked_from).toEqual([`${ORIGIN}/`]);
  expect(findings.get("t02")).toMatchObject({
    page_url: `${ORIGIN}/`,
    evidence: {
      count: 3,
      urls: [
        { reason: "status 404" },
        { reason: "canonical to another URL" },
        { reason: "noindex" },
      ],
    },
  });
});

test("noindex on the home page or a key page", () => {
  const hidden = { x_robots_tag: "noindex", indexable: false, in_sitemap: false };
  expect(check([home, page("/a", hidden)]).ids).toEqual([]);
  const keyed = { ...site, key_pages: [`${ORIGIN}/a`] };
  const { findings } = check([home, page("/a", hidden)], {}, "complete", keyed);
  expect(findings.get("t05--a")).toMatchObject({
    severity: "high",
    evidence: { x_robots_tag: "noindex" },
  });
});

test("orphan and deep pages, and never from a crawl that proves nothing", () => {
  const pages = [
    home,
    page("/a", { clicks_from_home: 3 }),
    page("/b", { clicks_from_home: 4 }),
    page("/c", { clicks_from_home: null, inlinks: 0 }),
  ];
  const { findings } = check(pages);
  expect([...findings.keys()]).toEqual(["l01--b", "l01--c"]);
  expect(findings.get("l01--c")?.evidence.checks).toEqual(["links.orphan"]);
  expect(check(pages, {}, "page_cap")).toMatchObject({ ids: [], skipped: ["L01"] });
  expect(check(pages, { links: [] })).toMatchObject({ ids: [], skipped: ["L01"] });
  const timeout = page("/d", { outcome: "timeout", status_code: null, indexable: null });
  expect(check([...pages, timeout])).toMatchObject({ ids: [], skipped: ["L01"] });
});

test("hreflang codes, self link and links back", () => {
  const to = (lang: string, path: string) => ({ lang, href: ORIGIN + path });
  const both = [to("en", "/a"), to("es-ES", "/es/a"), to("x-default", "/a")];
  const right = [home, page("/a", { hreflang: both }), page("/es/a", { hreflang: both })];
  expect(check(right).ids).toEqual([]);
  const wrong = [to("en_US", "/es/a"), to("en-UK", "/gone"), to("fr", "/not-crawled")];
  const { findings } = check([
    home,
    page("/a", { hreflang: wrong }),
    page("/es/a"),
    page("/gone", { status_code: 404, indexable: false, in_sitemap: false }),
  ]);
  expect(findings.get("t10--a")?.evidence).toMatchObject({
    invalid_codes: ["en_US", "en-UK"],
    no_self_reference: true,
    not_indexable: [`${ORIGIN}/gone`],
    no_return_link: [`${ORIGIN}/es/a`],
  });
});

test("social tags and images", () => {
  const { "og:image": _, ...rest } = home.open_graph;
  const social = check([home, page("/a", { open_graph: rest, twitter: {} })]).findings;
  expect(social.get("m04--a")?.evidence.missing).toEqual(["og:image", "twitter:card"]);
  const image = { src: "/i.png", alt: "", width: 10, height: 10, loading: null };
  const row = (images: object[]) => ({
    images: [{ url: `${ORIGIN}/a`, images: images as Crawl["images"][0]["images"] }],
  });
  expect(check([home, page("/a")], row([image])).ids).toEqual([]);
  const pixel = { ...image, alt: null, width: 1, height: 1 };
  expect(check([home, page("/a")], row([pixel])).ids).toEqual([]);
  const { findings } = check(
    [home, page("/a")],
    row([image, { ...image, alt: null }, { ...image, height: null }]),
  );
  expect(findings.get("p02--a")?.evidence).toMatchObject({
    checks: ["images.alt_missing", "images.size_missing"],
    without_alt: { count: 1 },
    without_size: { count: 1 },
  });
});

test("the business markup of the home page, sameAs included", () => {
  const s01 = (...json_ld: unknown[]) =>
    check([home, page("/a")], { structuredData: [{ url: `${ORIGIN}/`, json_ld }] });
  const { sameAs, logo, ...rest } = business;
  expect(s01(rest).findings.get("s01")).toMatchObject({
    severity: "medium",
    page_url: `${ORIGIN}/`,
    evidence: { missing: ["logo", "sameAs"] },
  });
  expect(s01({ ...business, sameAs: [] }).findings.get("s01")?.evidence.missing).toEqual([
    "sameAs",
  ]);
  // Split over two nodes, in a graph, or as the publisher of the site, it is still complete.
  expect(s01(rest, { "@graph": [{ "@type": "Organization", sameAs, logo }] }).ids).toEqual([]);
  expect(s01({ "@type": "WebSite", publisher: business }).ids).toEqual([]);
  // Somebody else's organisation is not the site's.
  const partner = { "@type": "WebPage", mentions: business };
  expect(s01(partner).findings.get("s01")?.evidence.checks).toEqual([
    "structured_data.no_business",
  ]);
  const broken = s01({ invalid: "not_json" });
  expect(broken).toMatchObject({ ids: ["s06--home"], skipped: ["S01"] });
});
