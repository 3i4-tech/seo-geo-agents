import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, test } from "vitest";

const HOOK = new URL("../plugins/seo-geo/hooks/propose-only.mjs", import.meta.url).pathname;
let root = "";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "seo-hook-"));
  for (const dir of ["findings", "proposals", "drafts"])
    mkdirSync(join(root, "seo", dir), { recursive: true });
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "seo", "site.json"), "{}");
});

function write(path: string, content: string, agent?: string, tool = "Write"): string {
  const run = spawnSync("node", [HOOK], {
    encoding: "utf8",
    input: JSON.stringify({
      cwd: root,
      tool_name: tool,
      tool_input: { file_path: path, content },
      ...(agent === undefined ? {} : { agent_type: agent }),
    }),
  });
  expect(run.status).toBe(0);
  return run.stdout === ""
    ? "allow"
    : (JSON.parse(run.stdout) as { hookSpecificOutput: { permissionDecision: string } })
        .hookSpecificOutput.permissionDecision;
}

const AGENT = "seo-geo:technical-auditor";
const pending = '{"status":"pending"}';

test("the plugin's agents write pending items and drafts, and nothing else", () => {
  expect(write(join(root, "seo/proposals/a.json"), pending, AGENT)).toBe("allow");
  expect(write("seo/findings/a.json", '{"status":"open"}', AGENT)).toBe("allow");
  expect(write("seo/drafts/a.md", "text", AGENT)).toBe("allow");
  expect(write("src/index.ts", "x", AGENT)).toBe("deny");
  expect(write("seo/drafts/../../src/index.ts", "x", AGENT)).toBe("deny");
  expect(write("seo/site.json", "{}", AGENT)).toBe("deny");
  expect(write("seo/facts.md", "x", AGENT)).toBe("deny");
  expect(write("seo/drafts/a.md", "x", AGENT, "Edit")).toBe("deny");
});

test("an agent cannot approve, nor overwrite a decision", () => {
  expect(write("seo/proposals/a.json", '{"status":"approved"}', AGENT)).toBe("deny");
  expect(write("seo/proposals/a.json", "not json", AGENT)).toBe("deny");
  writeFileSync(join(root, "seo/proposals/a.json"), '{"status":"rejected"}');
  expect(write("seo/proposals/a.json", pending, AGENT)).toBe("deny");
  writeFileSync(join(root, "seo/findings/a.json"), '{"status":"ignored"}');
  expect(write("seo/findings/a.json", '{"status":"open"}', AGENT)).toBe("deny");
});

test("a link out of seo/ is refused", () => {
  symlinkSync(join(root, "src"), join(root, "seo", "reports"));
  expect(write("seo/reports/2026-12.md", "x", AGENT)).toBe("deny");
});

test("everyone else is left alone", () => {
  expect(write("src/index.ts", "x")).toBe("allow");
  expect(write("src/index.ts", "x", "developer")).toBe("allow");
});
