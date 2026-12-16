import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { crawl } from "./lib/crawl.ts";
import { mechanicalChecks } from "./lib/mechanical-checks.ts";
import { findSiteFile, readSite } from "./lib/site.ts";
import { UsageError } from "./lib/util.ts";
import { writeFindings } from "./lib/write-findings.ts";

const USAGE = `seo-crawl [--max-pages 200] [--minutes 12]

Crawls the site in seo/site.json at one request a second, obeying robots.txt, and writes
seo/data/: crawl.json (summary), pages.ndjson, links.ndjson, images.ndjson and
structured-data.ndjson. It then runs the checks that need no judgement on that crawl: each problem
is a file in seo/findings/, and seo/data/checks.json lists them and what could not be checked. A
finding a person chose to ignore is left as it is.`;

const positive = (text: string, name: string, max: number): number => {
  const value = Number(text);
  if (!Number.isInteger(value) || value < 1 || value > max)
    throw new UsageError("usage", `--${name} must be a whole number from 1 to ${String(max)}`);
  return value;
};

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      "max-pages": { type: "string", default: "200" },
      minutes: { type: "string", default: "12" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) return console.log(USAGE);
  const file = findSiteFile(process.cwd());
  const site = readSite(file);
  const result = await crawl(site, {
    maxPages: positive(values["max-pages"], "max-pages", 2_000),
    budgetMs: positive(values.minutes, "minutes", 120) * 60_000,
    spacingMs: Number(process.env.SEO_CRAWL_SPACING_MS ?? 1_000),
    requestTimeoutMs: 20_000,
    onPage: (page, n) => {
      if (process.stderr.isTTY) process.stderr.write(`${String(n)} ${page.url}\n`);
    },
  });
  const dir = join(dirname(file), "data");
  await mkdir(dir, { recursive: true });
  const lines = (rows: readonly unknown[]) => rows.map((r) => `${JSON.stringify(r)}\n`).join("");
  await writeFile(join(dir, "crawl.json"), `${JSON.stringify(result.summary, null, 2)}\n`);
  await writeFile(join(dir, "pages.ndjson"), lines(result.pages));
  await writeFile(join(dir, "links.ndjson"), lines(result.links));
  await writeFile(join(dir, "structured-data.ndjson"), lines(result.structuredData));
  await writeFile(join(dir, "images.ndjson"), lines(result.images));
  console.log(
    `crawled ${String(result.summary.pages_fetched)} page(s), stopped: ${result.summary.stop_reason}; wrote ${dir}`,
  );
  const { findings, skipped } = mechanicalChecks(site, result);
  const { written, unchanged, ignored, unreadable } = await writeFindings(
    join(dirname(file), "findings"),
    findings,
  );
  const checks = {
    crawl_finished_at: result.summary.finished_at,
    stop_reason: result.summary.stop_reason,
    findings: { written, unchanged, ignored, unreadable },
    skipped,
  };
  await writeFile(join(dir, "checks.json"), `${JSON.stringify(checks, null, 2)}\n`);
  console.log(
    `checks: ${String(written.length)} finding(s) written, ${String(unchanged.length)} unchanged, ${String(ignored.length)} ignored by a person; skipped: ${skipped.map((s) => s.check_id).join(", ") || "none"}`,
  );
  if (unreadable.length > 0)
    console.error(`seo-crawl: left as they are, not valid findings: ${unreadable.join(", ")}`);
}

main().catch((error: unknown) => {
  console.error(`seo-crawl: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
