import { expect, test } from "vitest";
import { extractPageFacts, LIMITS, PageTooComplex } from "./html-page.ts";

test("a page nested up to the depth limit is read without recursion", () => {
  const depth = LIMITS.depth - 10;
  const html = `<html><body>${"<div>".repeat(depth)}<h2>Deep  heading</h2> fake words${"</div>".repeat(depth)}</body></html>`;
  expect(extractPageFacts(html)).toMatchObject({
    headings: [{ level: 2, text: "Deep heading" }],
    textLength: "Deep heading fake words".length,
    wordCount: 4,
  });
});

test("the word count counts words of the visible body text, across inline tags and blocks", () => {
  const html = `<html><head><title>Not counted</title></head><body><p>Fa<b>ke</b> words</p><p>here</p>
<script>var not = "counted";</script><div>end&nbsp;—&nbsp;fin</div></body></html>`;
  expect(extractPageFacts(html).wordCount).toBe(6);
  expect(extractPageFacts("<html><head><title>Only</title></head></html>").wordCount).toBe(0);
});

test("a page nested past the depth limit is refused while it is parsed", () => {
  const html = `<html><body>${"<div>".repeat(LIMITS.depth + 1)}`;
  expect(() => extractPageFacts(html)).toThrow(PageTooComplex);
});

test("hreflang, social tags and images are read, within limits", () => {
  const html = `<html><head>
<link rel="alternate" hreflang="es" href="/es"><link rel="alternate" type="application/rss+xml" href="/feed">
<link rel="canonical" href="/a"><link rel="canonical" href="/b">
<meta property="og:title" content="First"><meta property="og:title" content="Second">
<meta name="og:image" content="/i.png"><meta property="twitter:card" content="summary">
</head><body><img src="/a.png" alt="" width="40" height="30px" loading="LAZY">
<img data-src="/b.png" width="100%" height="auto"><img src="data:image/png;base64,AAAA" alt="x">
</body></html>`;
  const facts = extractPageFacts(html);
  expect(facts).toMatchObject({
    canonical: "/a",
    hreflang: [{ lang: "es", href: "/es" }],
    openGraph: { "og:title": "First", "og:image": "/i.png" },
    twitter: { "twitter:card": "summary" },
    imageCount: 3,
    images: [
      { src: "/a.png", alt: "", width: 40, height: 30, loading: "lazy" },
      { src: "/b.png", alt: null, width: null, height: null, loading: null },
      { src: "data:image/png", alt: "x" },
    ],
  });
  const many = extractPageFacts(`<body>${'<img src="/x.png">'.repeat(LIMITS.images + 5)}`);
  expect(many.images).toHaveLength(LIMITS.images);
  expect(many.imageCount).toBe(LIMITS.images + 5);
});
