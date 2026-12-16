// PreToolUse hook: this plugin's agents only propose. They may write findings, proposals, drafts
// and reports next to a seo/site.json, never the site's own files, and never a decision that
// belongs to a person. Sessions and agents from outside the plugin are left alone.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

const WRITABLE = new Set(["findings", "proposals", "drafts", "reports"]);
const START = { findings: "open", proposals: "pending" };

const statusOf = (text) => {
  try {
    return JSON.parse(text)?.status;
  } catch {
    return undefined;
  }
};

function refusal({ tool_name: tool, tool_input: input = {}, cwd = "." }) {
  if (tool !== "Write") return "use Write with the whole file";
  const file = resolve(cwd, String(input.file_path ?? ""));
  const folder = dirname(file);
  const kind = basename(folder);
  const seo = dirname(folder);
  if (!WRITABLE.has(kind) || basename(seo) !== "seo" || !existsSync(join(seo, "site.json")))
    return "its agents write only in seo/findings, seo/proposals, seo/drafts and seo/reports";
  if (existsSync(folder) && realpathSync(folder) !== join(realpathSync(seo), kind))
    return "that folder is a link to somewhere else";
  if (existsSync(file) && realpathSync(file) !== join(realpathSync(folder), basename(file)))
    return "that file is a link to somewhere else";
  const start = START[kind];
  if (start === undefined) return null;
  if (!file.endsWith(".json")) return `${kind} are .json files`;
  if (statusOf(String(input.content ?? "")) !== start)
    return `it must be valid JSON with "status": "${start}"; only a person moves it on`;
  if (!existsSync(file)) return null;
  const now = statusOf(readFileSync(file, "utf8"));
  if (kind === "proposals" && now !== "pending")
    return `a person already decided this proposal (${now}); do not propose it again`;
  if (kind === "findings" && now === "ignored")
    return "a person chose to ignore this finding; leave it";
  return null;
}

const event = JSON.parse(readFileSync(0, "utf8"));
if (String(event.agent_type ?? "").startsWith("seo-geo:")) {
  const reason = refusal(event);
  if (reason !== null)
    console.log(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: `seo-geo: ${reason}`,
        },
      }),
    );
}
