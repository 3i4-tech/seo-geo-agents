import { existsSync, readFileSync } from "node:fs";
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import {
  checkEngine,
  enginesWithKey,
  spendCapMicroUsd,
  summarise,
  type AiCheck,
} from "./lib/ai-check.ts";
import { geoFacts, siteQuestions } from "./lib/geo.ts";
import { ENGINES, estimateMicroUsd, type EngineName } from "./lib/geo-engines.ts";
import { findSiteFile, readSite } from "./lib/site.ts";
import { UsageError } from "./lib/util.ts";

const NAMES = Object.keys(ENGINES) as EngineName[];
const USAGE = `seo-ai-check [--engine <${NAMES.join("|")}>]... [--dry-run]

Asks each AI engine that has a key the site's questions, with web search on, and appends to
seo/data/ai-checks.ndjson whether each answer names the brand, cites the site and names
competitors; counts per month and engine go to ai-summary.json. The answers are not kept. Each call is billed to your account.

Keys: ${NAMES.map((n) => ENGINES[n].keyEnv).join(", ")}
Cap per engine and run: GEO_MAX_USD_PER_RUN (1 USD when unset).`;

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      engine: { type: "string", multiple: true },
      "dry-run": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) return console.log(USAGE);
  const unknown = values.engine?.find((name) => !(NAMES as string[]).includes(name));
  if (unknown !== undefined) throw new UsageError("usage", `unknown engine: ${unknown}`);
  const file = findSiteFile(process.cwd());
  const site = readSite(file);
  const questions = siteQuestions(site, geoFacts(site));
  const engines = (values.engine as EngineName[] | undefined) ?? enginesWithKey(process.env);
  if (values["dry-run"]) {
    console.log(questions.map((q, i) => `${String(i + 1)}. ${q}`).join("\n"));
    for (const name of engines) {
      const price = ENGINES[name].models[ENGINES[name].defaultModel];
      if (price === undefined) continue;
      const most = (estimateMicroUsd(ENGINES[name], price) * questions.length) / 1_000_000;
      console.log(`${name}: at most about $${most.toFixed(2)} (${ENGINES[name].defaultModel})`);
    }
    console.log(`cap per engine: $${(spendCapMicroUsd(process.env) / 1_000_000).toFixed(2)}`);
    return;
  }
  if (engines.length === 0)
    throw new UsageError("missing_api_key", "no engine has a key set; see seo-ai-check --help");

  const out = join(dirname(file), "data", "ai-checks.ndjson");
  const stored = existsSync(out)
    ? readFileSync(out, "utf8")
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => JSON.parse(line) as AiCheck)
    : [];
  await mkdir(dirname(out), { recursive: true });
  for (const name of engines) {
    try {
      const run = await checkEngine(name, site, { env: process.env, stored });
      await appendFile(out, run.rows.map((row) => `${JSON.stringify(row)}\n`).join(""));
      stored.push(...run.rows);
      console.log(
        `${name}: ${String(run.rows.length)} answered, ${String(run.alreadyStored)} already stored today, of ${String(run.questions)}; $${run.spentUsd.toFixed(4)}${run.stop === null ? "" : `; incomplete: ${run.stop}`}`,
      );
      if (run.stop !== null) process.exitCode = 1;
    } catch (error) {
      if (!(error instanceof UsageError)) throw error;
      console.error(`${name}: ${error.message}`);
      process.exitCode = 1;
    }
  }
  const summary = join(dirname(out), "ai-summary.json");
  await writeFile(summary, `${JSON.stringify(summarise(stored), null, 2)}\n`);
}

main().catch((error: unknown) => {
  console.error(`seo-ai-check: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
