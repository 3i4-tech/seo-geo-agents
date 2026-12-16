import { gunzipSync } from "node:zlib";
import {
  decodeBody,
  getFollowingRedirects,
  isBlocked,
  type Fetched,
  type Get,
} from "./http-get.ts";

export interface ParsedSitemap {
  kind: "urlset" | "index" | "invalid";
  locs: string[];
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

export const SITEMAP_MAX_LOCS = 50_000;
const MAX_LOC_LENGTH = 4_096;

const decodeXmlText = (text: string): string => {
  const trimmed = text.trim();
  const inner =
    trimmed.startsWith("<![CDATA[") && trimmed.endsWith("]]>") ? trimmed.slice(9, -3) : trimmed;
  return inner
    .replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{1,8});/gi, (whole, name: string) => {
      if (name.startsWith("#x") || name.startsWith("#X"))
        return String.fromCodePoint(Number.parseInt(name.slice(2), 16));
      if (name.startsWith("#")) return String.fromCodePoint(Number.parseInt(name.slice(1), 10));
      return ENTITIES[name.toLowerCase()] ?? whole;
    })
    .trim();
};

const withoutComments = (xml: string): string => {
  const kept: string[] = [];
  let at = 0;
  for (;;) {
    const open = xml.indexOf("<!--", at);
    if (open < 0) {
      kept.push(xml.slice(at));
      return kept.join("");
    }
    kept.push(xml.slice(at, open));
    const close = xml.indexOf("-->", open + 4);
    if (close < 0) return kept.join("");
    at = close + 3;
  }
};

const localName = (name: string): string => name.slice(name.indexOf(":") + 1).toLowerCase();

const tagNameAt = (xml: string, lt: number): string => {
  let end = lt + 1;
  while (end < xml.length && end - lt <= 64 && /[\w:.-]/.test(xml[end] ?? "")) end += 1;
  return xml.slice(lt + 1, end);
};

export function parseSitemapXml(xml: string): ParsedSitemap {
  const doc = withoutComments(xml);
  let root: ParsedSitemap["kind"] = "invalid";
  const locs: string[] = [];
  let at = 0;
  while (locs.length < SITEMAP_MAX_LOCS) {
    const lt = doc.indexOf("<", at);
    if (lt < 0) break;
    const name = localName(tagNameAt(doc, lt));
    at = lt + 1;
    if (root === "invalid") {
      if (name === "urlset") root = "urlset";
      else if (name === "sitemapindex") root = "index";
      continue;
    }
    if (name !== "loc") continue;
    const start = doc.indexOf(">", lt);
    if (start < 0) break;
    if (doc[start - 1] === "/") continue;
    let close = doc.indexOf("</", start);
    while (close >= 0 && localName(tagNameAt(doc, close + 1)) !== "loc")
      close = doc.indexOf("</", close + 2);
    if (close < 0) break;
    at = close + 2;
    if (close - start > MAX_LOC_LENGTH) continue;
    try {
      const loc = decodeXmlText(doc.slice(start + 1, close));
      if (loc !== "") locs.push(loc);
    } catch {
      continue;
    }
  }
  return { kind: root, locs: root === "invalid" ? [] : locs };
}

export interface SitemapFile {
  url: string;
  status: number | null;
  result: "urlset" | "index" | "invalid" | "not_found" | "error" | "too_large" | "skipped";
}

export interface SitemapRead {
  urls: string[];
  files: SitemapFile[];
  blocked: Fetched | null;
  timedOut: boolean;
}

const GZIP = [0x1f, 0x8b];

export async function readSitemaps(
  get: Get,
  starts: readonly string[],
  options: {
    maxFiles: number;
    maxUrls: number;
    maxBytes: number;
    allowed: (url: URL) => boolean;
    now: () => number;
    deadline: number;
  },
): Promise<SitemapRead> {
  const queue = [...starts];
  const seenFiles = new Set<string>();
  const urls = new Set<string>();
  const files: SitemapFile[] = [];
  while (queue.length > 0 && seenFiles.size < options.maxFiles && urls.size < options.maxUrls) {
    const start = queue.shift() ?? "";
    if (seenFiles.has(start)) continue;
    if (options.now() >= options.deadline)
      return { urls: [...urls], files, blocked: null, timedOut: true };
    seenFiles.add(start);
    let target: URL;
    try {
      target = new URL(start);
    } catch {
      files.push({ url: start, status: null, result: "skipped" });
      continue;
    }
    if (!options.allowed(target)) {
      files.push({ url: start, status: null, result: "skipped" });
      continue;
    }
    const followed = await getFollowingRedirects(get, target.href, {
      maxHops: 5,
      allowed: (hop) => (options.allowed(hop) ? "ok" : "out_of_scope"),
    });
    const { last } = followed;
    if (isBlocked(last)) return { urls: [...urls], files, blocked: last, timedOut: false };
    const status = last.status;
    if (followed.stop !== null || status === null || status >= 300) {
      files.push({
        url: start,
        status,
        result: status === 404 || status === 410 ? "not_found" : "error",
      });
      continue;
    }
    if (last.tooLarge || last.body === null) {
      files.push({ url: start, status, result: last.tooLarge ? "too_large" : "error" });
      continue;
    }
    let xml = last.body;
    if (GZIP.every((byte, i) => xml[i] === byte)) {
      try {
        xml = gunzipSync(xml, { maxOutputLength: options.maxBytes });
      } catch (error) {
        const tooLarge =
          error instanceof RangeError ||
          (error as { code?: unknown }).code === "ERR_BUFFER_TOO_LARGE";
        files.push({ url: start, status, result: tooLarge ? "too_large" : "error" });
        continue;
      }
    }
    const parsed = parseSitemapXml(
      decodeBody(xml, xml === last.body ? last.contentType : "application/xml"),
    );
    files.push({ url: start, status, result: parsed.kind });
    for (const loc of parsed.locs) {
      if (parsed.kind === "index") queue.push(loc);
      else if (urls.size < options.maxUrls) urls.add(loc);
    }
  }
  return { urls: [...urls], files, blocked: null, timedOut: false };
}
