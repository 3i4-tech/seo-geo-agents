import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";

const PLUGIN = new URL("../plugins/seo-geo/", import.meta.url).pathname;

function project(base_url: string): string {
  const root = mkdtempSync(join(tmpdir(), "seo-command-"));
  mkdirSync(join(root, "seo", "proposals"), { recursive: true });
  const site = {
    name: "Example Plumbing",
    base_url,
    locale: "en-US",
    market: { city: "Exampleton", service: "drain cleaning" },
    questions: ["Who cleans drains in Exampleton?"],
  };
  writeFileSync(join(root, "seo", "site.json"), JSON.stringify(site));
  return root;
}

const run = (script: string, args: string[], cwd: string, env: Record<string, string> = {}) =>
  new Promise<{ code: number | null; out: string }>((done) => {
    const path = new URL(script, import.meta.url).pathname;
    const child = spawn(process.execPath, [path, ...args], {
      cwd,
      env: { PATH: process.env.PATH ?? "", ...env },
    });
    let out = "";
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (chunk: Buffer) => (out += chunk.toString()));
    child.on("close", (code) => done({ code, out }));
  });

test("seo-crawl writes the crawl, the findings and what it skipped, and no proposal", async () => {
  const server = createServer((req, res) => {
    const ok = req.url === "/";
    res.writeHead(ok ? 200 : 404, { "content-type": "text/html" });
    res.end(ok ? `<h1>Drains</h1><p>${"word ".repeat(30)}</p><a href="/gone">x</a>` : "");
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  const root = project(`http://127.0.0.1:${String(port)}/`);
  const { code, out } = await run("crawl.ts", [], root, { SEO_CRAWL_SPACING_MS: "0" });
  server.close();
  expect(out).toContain("finding(s) written");
  expect(code).toBe(0);
  const findings = readdirSync(join(root, "seo", "findings")).toSorted();
  expect(findings).toEqual(
    ["m01--home", "m02--home", "m04--home", "s01", "t03--gone"].map((id) => `${id}.json`),
  );
  const checks = JSON.parse(readFileSync(join(root, "seo/data/checks.json"), "utf8")) as object;
  expect(checks).toMatchObject({ stop_reason: "complete", skipped: [] });
  expect(readdirSync(join(root, "seo", "proposals"))).toEqual([]);
});

test("seo-ai-check --dry-run gives every engine's estimate without a key", async () => {
  const root = project("https://example-plumbing.test/");
  const all = await run("ai-check.ts", ["--dry-run"], root);
  expect(all.code).toBe(0);
  expect(all.out.match(/at most about \$\d/g)).toHaveLength(4);
  expect(all.out.match(/no key set/g)).toHaveLength(4);
  const one = await run("ai-check.ts", ["--dry-run", "--engine", "gemini"], root);
  expect(one.out.match(/at most about \$\d/g)).toHaveLength(1);
  expect(readdirSync(join(root, "seo"))).not.toContain("data");
});

// An agent that runs with no one to ask may not read outside the project, where the plugin lives.
test("no agent or skill sends an agent to a file of the plugin", () => {
  const files = readdirSync(PLUGIN, { recursive: true, encoding: "utf8" }).filter(
    (file) => /^agents\/.*\.md$/.test(file) || file.endsWith("SKILL.md"),
  );
  expect(files.length).toBeGreaterThan(10);
  for (const file of files) {
    const text = readFileSync(join(PLUGIN, file), "utf8");
    expect(text, file).not.toMatch(/CLAUDE_PLUGIN_ROOT|plan-template\.md|template\.[a-z]{2}-/);
  }
});
