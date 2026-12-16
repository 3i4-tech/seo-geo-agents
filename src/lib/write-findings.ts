import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { Finding } from "./mechanical-checks.ts";
import { isRecord } from "./util.ts";

export interface Written {
  written: string[];
  unchanged: string[];
  ignored: string[];
  unreadable: string[];
}

// The date of the crawl always differs, and an agent may have added to the evidence: what counts is
// whether the values this crawl saw are already there.
const sameEvidence = (finding: Finding, stored: Record<string, unknown>): boolean => {
  const evidence = stored.evidence;
  return (
    isRecord(evidence) &&
    Object.entries(finding.evidence).every(
      ([name, value]) => name === "crawled_at" || isDeepStrictEqual(evidence[name], value),
    )
  );
};

/**
 * Writes each finding to `<dir>/<id>.json`. An ignored one is a person's decision and stays; an open
 * one with the same evidence stays, with whatever was added to it; a resolved one seen again opens.
 */
export async function writeFindings(
  dir: string,
  findings: ReadonlyMap<string, Finding>,
): Promise<Written> {
  const result: Written = { written: [], unchanged: [], ignored: [], unreadable: [] };
  await mkdir(dir, { recursive: true });
  for (const [id, finding] of findings) {
    const file = join(dir, `${id}.json`);
    if (existsSync(file)) {
      let stored: unknown;
      try {
        stored = JSON.parse(await readFile(file, "utf8"));
      } catch {
        stored = null;
      }
      const status = isRecord(stored) ? stored.status : undefined;
      if (status === "ignored") {
        result.ignored.push(id);
        continue;
      }
      // Not a finding this code understands: it may hold a decision.
      if (!isRecord(stored) || (status !== "open" && status !== "resolved")) {
        result.unreadable.push(id);
        continue;
      }
      if (status === "open" && sameEvidence(finding, stored)) {
        result.unchanged.push(id);
        continue;
      }
    }
    await writeFile(file, `${JSON.stringify(finding, null, 2)}\n`);
    result.written.push(id);
  }
  return result;
}
