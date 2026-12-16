import { expect, test } from "vitest";
import type { Fetched } from "./http-get.ts";
import {
  crawlDelayFor,
  normalizeRobotsPath,
  parseRobotsTxt,
  readRobotsTxt,
  ROBOTS_MAX_PATTERN_LENGTH,
  ROBOTS_MAX_RULES,
  robotsMatcher,
  rulesFor,
  type RobotsTxt,
} from "./robots-txt.ts";

const parsed = (text: string): RobotsTxt => {
  const robots = parseRobotsTxt(text);
  if (robots === null) throw new Error("robots.txt over its limits");
  return robots;
};

const allowed = (text: string, path: string, token = "FakeBot") =>
  robotsMatcher(rulesFor(parsed(text), token))(new URL(path, "https://fake.example.test"));

test("the longest matching rule wins, and allow wins a tie", () => {
  const robots = "User-agent: *\nDisallow: /shop\nAllow: /shop/public\nDisallow: /x\nAllow: /x\n";
  expect(allowed(robots, "/shop/cart")).toBe(false);
  expect(allowed(robots, "/shop/public/page")).toBe(true);
  expect(allowed(robots, "/x")).toBe(true);
  expect(allowed(robots, "/other")).toBe(true);
});

test("wildcards and end anchors match as RFC 9309 says", () => {
  const robots = "User-agent: *\nDisallow: /*.pdf$\nDisallow: /tmp*/cache\n";
  expect(allowed(robots, "/files/report.pdf")).toBe(false);
  expect(allowed(robots, "/files/report.pdf.html")).toBe(true);
  expect(allowed(robots, "/tmp-1/cache/a")).toBe(false);
});

test("a * in the middle matches any run, and a $ that does not end the pattern is a plain character", () => {
  const robots = "User-agent: *\nDisallow: /a*b**c\nDisallow: /price$list\nDisallow: /end*$\n";
  expect(allowed(robots, "/a-x-b-y-c-z")).toBe(false);
  expect(allowed(robots, "/abc")).toBe(false);
  expect(allowed(robots, "/a-c-b")).toBe(true);
  expect(allowed(robots, "/price$list/2")).toBe(false);
  expect(allowed(robots, "/price")).toBe(true);
  expect(allowed(robots, "/endless")).toBe(false);
});

test("percent-encoding cannot slip past a rule: paths and patterns are compared normalised", () => {
  const robots =
    "User-agent: *\nDisallow: /secret\nDisallow: /caf%C3%A9\nDisallow: /naïve\nDisallow: /a%2Fb\n";
  expect(allowed(robots, "/sec%72et")).toBe(false);
  expect(allowed(robots, "/%73ecret/page")).toBe(false);
  expect(allowed(robots, "/caf%c3%a9")).toBe(false);
  expect(allowed(robots, "/café")).toBe(false);
  expect(allowed(robots, "/na%C3%AFve")).toBe(false);
  expect(allowed(robots, "/a%2fb")).toBe(false);
  expect(allowed(robots, "/a/b")).toBe(true);
});

test("a character the URL parser percent-encodes matches the same raw character in a rule", () => {
  const robots =
    'User-agent: *\nDisallow: /x{y}\nDisallow: /a"b\nDisallow: /a<b>\nDisallow: /a^b\nDisallow: /a`b\n';
  for (const path of ["/x{y}", '/a"b', "/a<b>", "/a^b", "/a`b", "/x%7by%7d"])
    expect(allowed(robots, path), path).toBe(false);
});

const RESERVED = ":/?#[]@!$&'()*+,;=";
const percentForms = (char: string): [string, string] => {
  const upper = [...new TextEncoder().encode(char)]
    .map((byte) => `%${byte.toString(16).toUpperCase().padStart(2, "0")}`)
    .join("");
  return [upper, upper.toLowerCase()];
};

test("every character compares the same in a rule and in a URL, raw or percent-encoded", () => {
  const chars = [
    ...Array.from({ length: 0x7f - 0x20 }, (_, i) => String.fromCharCode(0x20 + i)),
    "é",
    " ",
    "日",
    "😀",
  ];
  const parts = [
    { part: "pathname", at: (piece: string) => `/x${piece}y` },
    { part: "search", at: (piece: string) => `/q?x${piece}y` },
  ] as const;
  const wrong: string[] = [];
  for (const char of chars)
    for (const { part, at } of parts) {
      const encoded = percentForms(char);
      const ruleForms = [...(char === "#" || char === "*" ? [] : [char]), ...encoded];
      const urlKeepsRaw = char !== "#" && !(char === "\\" && part === "pathname");
      const urlForms = [...(urlKeepsRaw ? [char] : []), ...encoded];
      const parse = (piece: string) => new URL(at(piece), "https://fake.example.test");
      const parserMerges = parse(char)[part] === parse(encoded[0])[part];
      const oneResource = !RESERVED.includes(char) || parserMerges;
      for (const rule of ruleForms)
        for (const piece of urlForms) {
          const disallowed = (rule === char) === (piece === char) || oneResource;
          const url = parse(piece);
          const got = !robotsMatcher([{ allow: false, pattern: at(rule) }])(url);
          if (got !== disallowed)
            wrong.push(
              `rule ${at(rule)} vs ${url.pathname}${url.search}: disallowed ${String(got)}`,
            );
        }
    }
  expect(wrong).toEqual([]);
});

test("a malformed escape, an encoded NUL and a double encoding are compared as written", () => {
  const robots =
    "User-agent: *\nDisallow: /a%zz\nDisallow: /100%\nDisallow: /x%00\nDisallow: /%2573ecret\n";
  expect(allowed(robots, "/a%zz")).toBe(false);
  expect(allowed(robots, "/a%25zz")).toBe(false);
  expect(allowed(robots, "/100%25")).toBe(false);
  expect(allowed(robots, "/x%00")).toBe(false);
  expect(allowed(robots, "/x")).toBe(true);
  expect(allowed(robots, "/%2573ecret")).toBe(false);
  expect(allowed(robots, "/%73ecret")).toBe(true);
  expect(allowed("User-agent: *\nDisallow: /secret\n", "/%2573ecret")).toBe(true);
  expect(allowed("User-agent: *\nDisallow: /x\n", "/x%00")).toBe(false);
});

test("normalising a path of a million percent signs stays linear", () => {
  const started = performance.now();
  expect(normalizeRobotsPath("%".repeat(1_000_000))).toHaveLength(3_000_000);
  expect(normalizeRobotsPath("%2".repeat(500_000))).toHaveLength(2_000_000);
  expect(performance.now() - started).toBeLessThan(1_000);
});

test("a hostile wildcard pattern is matched in linear time", () => {
  const robots = `User-agent: *\nDisallow: /${"a*".repeat(1_000)}b\n`;
  const path = `/${"a".repeat(2_000)}`;
  const started = performance.now();
  expect(allowed(robots, path)).toBe(true);
  expect(performance.now() - started).toBeLessThan(200);
});

test("the rules are compiled once, so many URLs against many rules stay fast", () => {
  const lines = Array.from(
    { length: ROBOTS_MAX_RULES },
    (_, i) => `Disallow: /*a*a*a*a*a*b${String(i)}`,
  );
  const matcher = robotsMatcher(
    rulesFor(parsed(`User-agent: *\n${lines.join("\n")}\n`), "FakeBot"),
  );
  const url = new URL(`/${"a".repeat(300)}`, "https://fake.example.test");
  const started = performance.now();
  for (let i = 0; i < 20; i += 1) expect(matcher(url)).toBe(true);
  expect(performance.now() - started).toBeLessThan(2_000);
});

test("a robots.txt with more rules, or a longer pattern, than the crawler reads is refused", () => {
  const rules = (n: number) =>
    Array.from({ length: n }, (_, i) => `Disallow: /p${String(i)}`).join("\n");
  expect(parseRobotsTxt(`User-agent: *\n${rules(ROBOTS_MAX_RULES)}\n`)).not.toBeNull();
  expect(parseRobotsTxt(`User-agent: *\n${rules(ROBOTS_MAX_RULES + 1)}\n`)).toBeNull();
  expect(
    parseRobotsTxt(`User-agent: *\nDisallow: /${"x".repeat(ROBOTS_MAX_PATTERN_LENGTH)}\n`),
  ).toBeNull();
});

test("consecutive user-agent lines share one group, and comments and blank rules are ignored", () => {
  const robots =
    "# fake\nUser-agent: OtherBot\nUser-agent: fakebot # us\nDisallow: /a\nDisallow:\n\nUser-agent: *\nDisallow: /\n";
  expect(allowed(robots, "/a")).toBe(false);
  expect(allowed(robots, "/b")).toBe(true);
  expect(allowed(robots, "/b", "Unknown")).toBe(false);
});

test("every group is kept, so a later check can ask what another bot may fetch", () => {
  const robots = parsed(
    "User-agent: *\nAllow: /\n\nUser-agent: FakeAiBot\nDisallow: /\n\nUser-agent: OtherBot\nDisallow: /private\n",
  );
  expect(robots.groups.map((g) => g.agents)).toEqual([["*"], ["fakeaibot"], ["otherbot"]]);
  const root = new URL("https://fake.example.test/");
  expect(robotsMatcher(rulesFor(robots, "FakeAiBot"))(root)).toBe(false);
  expect(robotsMatcher(rulesFor(robots, "OtherBot"))(root)).toBe(true);
  expect(robotsMatcher(rulesFor(robots, "AnyBot"))(root)).toBe(true);
});

test("sitemap lines are read wherever they appear", () => {
  expect(
    parsed(
      "Sitemap: https://fake.example.test/a.xml\nUser-agent: *\nAllow: /\nsitemap: https://fake.example.test/b.xml\n",
    ).sitemaps,
  ).toEqual(["https://fake.example.test/a.xml", "https://fake.example.test/b.xml"]);
});

test("a robots.txt with no group for anyone allows everything", () => {
  expect(allowed("Sitemap: https://fake.example.test/a.xml\n", "/anything")).toBe(true);
  expect(allowed("", "/anything")).toBe(true);
});

test("a robots.txt cut at the size cap drops its last, partial line", async () => {
  const body = Buffer.from("User-agent: *\nDisallow: /private\nAllow: /private/open-only-th");
  const fetched: Fetched = {
    url: "https://fake.example.test/robots.txt",
    status: 200,
    error: null,
    contentType: "text/plain",
    location: null,
    xRobotsTag: null,
    mitigated: false,
    body,
    tooLarge: true,
  };
  const read = await readRobotsTxt(() => Promise.resolve(fetched), "https://fake.example.test");
  expect(read).toMatchObject({ status: "parsed", body });
  if (read.status !== "parsed") return;
  expect(rulesFor(read.robots, "FakeBot")).toEqual([{ allow: false, pattern: "/private" }]);
});

test("a Crawl-delay is read per group, the largest of the obeyed groups' valid values wins", () => {
  const robots = parsed(
    "Crawl-delay: 99\nUser-agent: *\nCrawl-delay: 7\n\nUser-agent: FakeBot\nCrawl-delay: 2.5\nCrawl-delay: 1\n\nUser-agent: fakebot\nCrawl-delay: 4\n\nUser-agent: OtherBot\nDisallow: /\n",
  );
  expect(robots.groups.map((g) => g.crawlDelaySeconds)).toEqual([7, 2.5, 4, null]);
  expect(crawlDelayFor(robots, "FakeBot")).toBe(4);
  expect(crawlDelayFor(robots, "OtherBot")).toBeNull();
  expect(crawlDelayFor(robots, "AnyBot")).toBe(7);
  expect(crawlDelayFor(parsed(""), "FakeBot")).toBeNull();
});

test("a Crawl-delay that is not a plain non-negative decimal is ignored", () => {
  for (const value of ["-5", "soon", "Infinity", "NaN", "1e3", "", "5s", "+3", "2,5", "0x10"])
    expect(crawlDelayFor(parsed(`User-agent: *\nCrawl-delay: ${value}\n`), "FakeBot")).toBeNull();
  expect(crawlDelayFor(parsed("User-agent: *\nCrawl-delay: 3 # polite\n"), "FakeBot")).toBe(3);
  expect(crawlDelayFor(parsed(`User-agent: *\nCrawl-delay: ${"9".repeat(400)}\n`), "FakeBot")).toBe(
    Infinity,
  );
});
