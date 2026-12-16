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
