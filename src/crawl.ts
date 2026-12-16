import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { crawl } from "./lib/crawl.ts";
import { findSiteFile, readSite } from "./lib/site.ts";
import { UsageError } from "./lib/util.ts";

const USAGE = `seo-crawl [--max-pages 200] [--minutes 12]

Crawls the site in seo/site.json at one request a second, obeying robots.txt, and writes
seo/data/: crawl.json (summary), pages.ndjson, links.ndjson and structured-data.ndjson.`;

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
  const result = await crawl(readSite(file), {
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
  console.log(
    `crawled ${String(result.summary.pages_fetched)} page(s), stopped: ${result.summary.stop_reason}; wrote ${dir}`,
  );
}

main().catch((error: unknown) => {
  console.error(`seo-crawl: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
