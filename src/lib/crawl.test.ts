import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, test } from "vitest";
import { crawl, headerNoindex } from "./crawl.ts";

let server: Server | undefined;
afterEach(() => server?.close());

type Reply = [status: number, body: string, headers?: Record<string, string>];

async function serve(routes: (origin: string) => Record<string, Reply>) {
  const hits: string[] = [];
  let map: Record<string, Reply> = {};
  server = createServer((req, res) => {
    hits.push(req.url ?? "");
    const [status, body, headers] = map[req.url ?? ""] ?? [404, "<title>Gone</title>"];
    res.writeHead(status, { "content-type": "text/html", ...headers }).end(body);
  });
  await new Promise<void>((done) => server?.listen(0, "127.0.0.1", done));
  const origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  map = routes(origin);
  const run = (maxPages = 50) =>
    crawl(
      { name: "Fake", base_url: `${origin}/`, locale: "en-US" },
      { maxPages, spacingMs: 0, budgetMs: 10_000, requestTimeoutMs: 2_000 },
    );
  return { origin, hits, run };
}

test("reads pages, links, sitemap, robots.txt, structured data and click depth", async () => {
  const { origin, hits, run } = await serve((o) => ({
    "/robots.txt": [
      200,
      "User-agent: GPTBot\nDisallow: /\n\nUser-agent: *\nDisallow: /private",
      {},
    ],
    "/sitemap.xml": [
      200,
      `<urlset><url><loc>${o}/</loc></url><url><loc>${o}/orphan</loc></url></urlset>`,
    ],
    "/": [
      200,
      `<title>Fáke 😀</title><meta name="description" content="Desc"><link rel="canonical" href="/">
       <script type="application/ld+json">{"@graph":[{"@type":"Plumber"},{"@type":["WebSite"]}]}</script>
       <body><h1>Home</h1><a href="/a">Service A</a><a href="/old">Old</a><a href="/private">P</a>
       <a href="https://other.example.test/">Out</a></body>`,
    ],
    "/a": [200, `<meta name="robots" content="noindex,follow"><a href="/missing">click here</a>`],
    "/old": [301, "", { location: "/a" }],
    "/orphan": [200, `<title>Orphan</title><link rel="canonical" href="/a">`],
  }));
  const { summary, pages, links, structuredData } = await run();
  const page = (path: string) => pages.find((p) => p.url === origin + path);
  expect(summary).toMatchObject({ stop_reason: "complete", sitemap_url_count: 2 });
  expect(summary.robots.home_allowed_for).toMatchObject({ GPTBot: false, Googlebot: true });
  expect(page("/")).toMatchObject({
    title_length: 6,
    meta_description_length: 4,
    indexable: true,
    external_links: 1,
    clicks_from_home: 0,
    json_ld_types: ["Plumber", "WebSite"],
    in_sitemap: true,
  });
  expect(page("/a")).toMatchObject({ indexable: false, inlinks: 1, clicks_from_home: 1 });
  expect(page("/old")).toMatchObject({ status_code: 301, outcome: "redirected", title: null });
  expect(page("/missing")).toMatchObject({
    status_code: 404,
    indexable: false,
    clicks_from_home: 2,
  });
  expect(page("/orphan")).toMatchObject({ indexable: false, inlinks: 0, clicks_from_home: null });
  expect(page("/private")?.outcome).toBe("disallowed");
  expect(hits).not.toContain("/private");
  expect(links).toContainEqual({
    from: `${origin}/a`,
    to: `${origin}/missing`,
    text: "click here",
  });
  expect(structuredData).toHaveLength(1);
});

test("stops at the page cap, and at a block", async () => {
  const first = await serve(() => ({ "/": [200, '<a href="/b">b</a>'], "/b": [200, "b"] }));
  expect((await first.run(1)).summary).toMatchObject({ stop_reason: "page_cap", pages_fetched: 1 });
  server?.close();
  const second = await serve(() => ({ "/": [200, '<a href="/b">b</a>'], "/b": [403, "no"] }));
  expect((await second.run()).summary).toMatchObject({
    stop_reason: "blocked",
    stopped_at: { status: 403 },
  });
});

test("crawls nothing when robots.txt cannot be read", async () => {
  const { hits, run } = await serve(() => ({ "/robots.txt": [500, ""] }));
  await expect(run()).rejects.toThrow(/robots\.txt is unreachable/);
  expect(hits).toEqual(["/robots.txt"]);
});

test("X-Robots-Tag counts for indexable when it addresses every crawler or Googlebot", async () => {
  expect(headerNoindex("noindex, nofollow")).toBe(true);
  expect(headerNoindex("googlebot: nofollow, noindex")).toBe(true);
  expect(headerNoindex("otherbot: noindex, nofollow")).toBe(false);
  expect(headerNoindex("otherbot: noindex, googlebot: none")).toBe(true);
  expect(headerNoindex("max-image-preview: none, max-snippet: 20")).toBe(false);
  expect(headerNoindex("unavailable_after: 25 Jun 2030 15:00:00 PST")).toBe(false);
  expect(headerNoindex(null)).toBe(false);
  const { origin, run } = await serve(() => ({
    "/": [200, `<title>Home</title><a href="/hidden">h</a><a href="/file.pdf">f</a>`],
    "/hidden": [200, "<title>Hidden</title>", { "x-robots-tag": "noindex" }],
    "/file.pdf": [200, "%PDF", { "content-type": "application/pdf", "x-robots-tag": "none" }],
  }));
  const { pages } = await run();
  const page = (path: string) => pages.find((p) => p.url === origin + path);
  expect(page("/")).toMatchObject({ indexable: true, x_robots_tag: null });
  expect(page("/hidden")).toMatchObject({ indexable: false, x_robots_tag: "noindex" });
  expect(page("/file.pdf")).toMatchObject({ indexable: false, outcome: "not_html" });
});

test("a link through a redirect or with a query string reaches the page", async () => {
  const { origin, run } = await serve((o) => ({
    "/": [301, "", { location: "/en" }],
    "/en": [200, `<a href="/a">a</a><a href="/b?from=home">b</a>`],
    "/a": [301, "", { location: "/a/" }],
    "/a/": [200, `<link rel="alternate" hreflang="es" href="/es/a"><img src="/i.png">`],
    "/b": [200, "b"],
    "/sitemap.xml": [200, `<urlset><url><loc>${o}/b</loc></url></urlset>`],
  }));
  const { pages, images } = await run();
  const page = (path: string) => pages.find((p) => p.url === origin + path);
  expect(page("/en")?.clicks_from_home).toBe(0);
  expect(page("/a/")).toMatchObject({
    inlinks: 1,
    clicks_from_home: 1,
    image_count: 1,
    hreflang: [{ lang: "es", href: `${origin}/es/a` }],
  });
  expect(page("/b")).toMatchObject({ inlinks: 1, clicks_from_home: 1 });
  expect(images).toHaveLength(1);
});
