import { gzipSync } from "node:zlib";
import { expect, test } from "vitest";
import type { Fetched } from "./http-get.ts";
import { parseSitemapXml, readSitemaps, SITEMAP_MAX_LOCS } from "./sitemap.ts";

test("a urlset gives its locations, with XML entities and CDATA decoded", () => {
  const xml = `<?xml version="1.0"?>
<!-- <loc>https://fake.example.test/commented</loc> -->
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc> https://fake.example.test/a?x=1&amp;y=2 </loc></url>
  <url><loc><![CDATA[https://fake.example.test/b]]></loc></url>
  <url><loc>https://fake.example.test/&#x63;</loc></url>
</urlset>`;
  expect(parseSitemapXml(xml)).toEqual({
    kind: "urlset",
    locs: [
      "https://fake.example.test/a?x=1&y=2",
      "https://fake.example.test/b",
      "https://fake.example.test/c",
    ],
  });
});

test("a sitemap index is told apart from a urlset", () => {
  const xml = `<sitemapindex><sitemap><loc>https://fake.example.test/s1.xml</loc></sitemap></sitemapindex>`;
  expect(parseSitemapXml(xml)).toEqual({
    kind: "index",
    locs: ["https://fake.example.test/s1.xml"],
  });
});

test("a document that is not a sitemap is invalid", () => {
  expect(
    parseSitemapXml("<html><body><loc>https://fake.example.test/</loc></body></html>"),
  ).toEqual({ kind: "invalid", locs: [] });
});

test("a prefixed or self-closed loc is read like a plain one, and an empty one is skipped", () => {
  const xml = `<s:urlset xmlns:s="http://www.sitemaps.org/schemas/sitemap/0.9"><s:url><s:loc>https://fake.example.test/a</s:loc></s:url><url><loc/></url><url><LOC>https://fake.example.test/b</LOC></url></s:urlset>`;
  expect(parseSitemapXml(xml)).toEqual({
    kind: "urlset",
    locs: ["https://fake.example.test/a", "https://fake.example.test/b"],
  });
});

test.each([
  ["an unclosed loc", "<loc>"],
  ["an unclosed comment", "<!--"],
  ["a loc closed by another tag", "<loc>x</url>"],
])("a 5 MiB sitemap made of %s is read in linear time", (_, unit) => {
  const xml = `<urlset>${unit.repeat(Math.floor((5 * 1024 * 1024) / unit.length))}`;
  const started = performance.now();
  parseSitemapXml(xml);
  expect(performance.now() - started).toBeLessThan(1_000);
});

test("a sitemap gives at most its cap of locations", () => {
  const xml = `<urlset>${"<url><loc>https://fake.example.test/p</loc></url>".repeat(SITEMAP_MAX_LOCS + 10)}</urlset>`;
  expect(parseSitemapXml(xml).locs).toHaveLength(SITEMAP_MAX_LOCS);
});

const served =
  (body: Buffer): ((url: string) => Promise<Fetched>) =>
  (url) =>
    Promise.resolve({
      url,
      status: 200,
      error: null,
      contentType: "application/x-gzip",
      location: null,
      xRobotsTag: null,
      mitigated: false,
      body,
      tooLarge: false,
    });

test("a gzip sitemap is read, and one that inflates past the size cap is not", async () => {
  const xml = `<urlset><url><loc>https://fake.example.test/zipped</loc></url>${"<!-- pad -->".repeat(1_000)}</urlset>`;
  const options = {
    maxFiles: 5,
    maxUrls: 100,
    maxBytes: 1_000_000,
    allowed: () => true,
    now: () => 0,
    deadline: Infinity,
  };
  const read = await readSitemaps(
    served(gzipSync(xml)),
    ["https://fake.example.test/s.xml.gz"],
    options,
  );
  expect(read.urls).toEqual(["https://fake.example.test/zipped"]);
  expect(read.files).toMatchObject([{ result: "urlset" }]);

  const bomb = await readSitemaps(
    served(gzipSync(Buffer.alloc(5_000_000))),
    ["https://fake.example.test/b.xml.gz"],
    {
      ...options,
      maxBytes: 100_000,
    },
  );
  expect(bomb).toMatchObject({ urls: [], files: [{ result: "too_large" }] });
});

test("reading sitemaps stops between files once the deadline has passed", async () => {
  let now = 0;
  const index = `<sitemapindex>${["a", "b", "c"].map((n) => `<sitemap><loc>https://fake.example.test/${n}.xml</loc></sitemap>`).join("")}</sitemapindex>`;
  const requested: string[] = [];
  const get = (url: string): Promise<Fetched> => {
    requested.push(url);
    now += 20_000;
    const body = url.endsWith("index.xml")
      ? index
      : `<urlset><url><loc>${url.replace(".xml", "-page")}</loc></url></urlset>`;
    return Promise.resolve({
      url,
      status: 200,
      error: null,
      contentType: "application/xml",
      location: null,
      xRobotsTag: null,
      mitigated: false,
      body: Buffer.from(body),
      tooLarge: false,
    });
  };
  const read = await readSitemaps(get, ["https://fake.example.test/index.xml"], {
    maxFiles: 10,
    maxUrls: 100,
    maxBytes: 1_000_000,
    allowed: () => true,
    now: () => now,
    deadline: 30_000,
  });
  expect(requested).toEqual([
    "https://fake.example.test/index.xml",
    "https://fake.example.test/a.xml",
  ]);
  expect(read).toMatchObject({
    timedOut: true,
    urls: ["https://fake.example.test/a-page"],
    files: [{ result: "index" }, { result: "urlset" }],
  });
});
