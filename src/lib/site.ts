import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isRecord, UsageError } from "./util.ts";

export interface Site {
  name: string;
  base_url: string;
  locale: string;
  market?: unknown;
  keywords?: unknown;
  competitors?: unknown;
  questions?: unknown;
  key_pages?: unknown;
}

export const SITE_FILE = join("seo", "site.json");

// Looks for seo/site.json from the working directory upwards, as git does for its own folder.
export function findSiteFile(from: string): string {
  for (let dir = resolve(from); ; dir = dirname(dir)) {
    const file = join(dir, SITE_FILE);
    if (existsSync(file)) return file;
    if (dirname(dir) === dir)
      throw new UsageError("no_site_file", `no ${SITE_FILE} here or above; run /seo-geo:setup`);
  }
}

export function readSite(file: string): Site {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new UsageError("invalid_site_file", `${file} is missing or not valid JSON`);
  }
  if (!isRecord(value)) throw new UsageError("invalid_site_file", `${file} is not an object`);
  for (const key of ["name", "base_url", "locale"])
    if (typeof value[key] !== "string" || value[key].trim() === "")
      throw new UsageError("invalid_site_file", `${file}: "${key}" is required`);
  const site = value as unknown as Site;
  const url = URL.parse(site.base_url);
  if (url === null || (url.protocol !== "https:" && url.protocol !== "http:"))
    throw new UsageError("invalid_base_url", `${file}: "base_url" is not an http(s) URL`);
  return site;
}
