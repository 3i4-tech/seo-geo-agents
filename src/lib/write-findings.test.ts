import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, test } from "vitest";
import type { Finding } from "./mechanical-checks.ts";
import { writeFindings } from "./write-findings.ts";

const finding = (length: number, crawled_at = "2026-12-02"): Finding => ({
  check_id: "M01",
  category: "metadata",
  severity: "medium",
  status: "open",
  page_url: "https://example-plumbing.test/a",
  title: "Title is long",
  description: "Long.",
  evidence: { checks: ["meta.title_length"], title_length: length, crawled_at },
  recommendation: "Shorten it.",
});

let dir = "";
beforeEach(() => {
  dir = join(mkdtempSync(join(tmpdir(), "seo-findings-")), "seo", "findings");
});
const write = (length: number, at?: string) =>
  writeFindings(dir, new Map([["m01--a", finding(length, at)]]));
const read = () => JSON.parse(readFileSync(join(dir, "m01--a.json"), "utf8")) as Finding;
const store = (value: unknown) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "m01--a.json"), JSON.stringify(value));
};

test("a new finding is written, and kept while its evidence holds", async () => {
  expect((await write(70)).written).toEqual(["m01--a"]);
  // An agent lowered it and added to it: the next crawl leaves that work alone.
  const judged = { ...read(), severity: "low", evidence: { ...read().evidence, file: "a.tsx" } };
  store(judged);
  expect((await write(70, "2026-12-03")).unchanged).toEqual(["m01--a"]);
  expect(read()).toEqual(judged);
  expect((await write(80)).written).toEqual(["m01--a"]);
  expect(read().evidence.title_length).toBe(80);
});

test("an ignored finding stays ignored, whatever the crawl sees", async () => {
  const ignored = { ...finding(70), status: "ignored" };
  store(ignored);
  expect(await write(90)).toMatchObject({ written: [], ignored: ["m01--a"] });
  expect(read()).toEqual(ignored);
});

test("a resolved finding seen again opens", async () => {
  store({ ...finding(70), status: "resolved", resolved_on: "2026-12-01" });
  await write(70);
  expect(read()).toEqual(finding(70));
});

test("a file it does not understand is left as it is", async () => {
  store("a note");
  expect((await write(70)).unreadable).toEqual(["m01--a"]);
  expect(read()).toBe("a note");
});
