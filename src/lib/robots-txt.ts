import { getFollowingRedirects, isBlocked, type Get } from "./http-get.ts";

export interface RobotsRule {
  allow: boolean;
  pattern: string;
}

export interface RobotsGroup {
  agents: string[];
  rules: RobotsRule[];
  crawlDelaySeconds: number | null;
}

export interface RobotsTxt {
  groups: RobotsGroup[];
  sitemaps: string[];
}

export const ROBOTS_TXT_MAX_BYTES = 512 * 1024;
export const ROBOTS_MAX_RULES = 5_000;
export const ROBOTS_MAX_PATTERN_LENGTH = 2_048;
const ROBOTS_MAX_SITEMAPS = 50;

const CRAWL_DELAY = /^\d+(?:\.\d+)?$/;

const UNRESERVED = /^[A-Za-z0-9\-._~]$/;
const RESERVED = new Set(":/?#[]@!$&'()*+,;=");

const reservedEncodedByUrlParser = (part: "pathname" | "search"): Map<string, string> => {
  const prefix = part === "pathname" ? "/a" : "?a";
  const table = new Map<string, string>();
  for (const char of RESERVED) {
    const parsed = new URL(`https://robots.invalid/${part === "search" ? "?" : ""}a${char}b`)[part];
    if (!parsed.startsWith(prefix) || !parsed.endsWith("b")) continue;
    const encoded = parsed.slice(prefix.length, -1);
    if (encoded !== char) table.set(char, encoded);
  }
  return table;
};

const URL_PARSER_ENCODES = {
  path: reservedEncodedByUrlParser("pathname"),
  query: reservedEncodedByUrlParser("search"),
};

// One form for both sides: unreserved escapes decoded, every other character outside RFC 3986's
// reserved set percent-encoded; a reserved character keeps raw and encoded apart (RFC 3986 §2.2)
// unless the URL parser itself encodes it in that part of the URL.
export function normalizeRobotsPath(text: string): string {
  let inQuery = false;
  return text.toWellFormed().replace(/%[0-9A-Fa-f]{2}|[^A-Za-z0-9\-._~*]/gu, (piece) => {
    if (piece.length === 3 && piece.startsWith("%")) {
      const char = String.fromCharCode(Number.parseInt(piece.slice(1), 16));
      return UNRESERVED.test(char) ? char : piece.toUpperCase();
    }
    if (piece === "?" && !inQuery) {
      inQuery = true;
      return piece;
    }
    if (!RESERVED.has(piece)) return encodeURIComponent(piece);
    return (inQuery ? URL_PARSER_ENCODES.query : URL_PARSER_ENCODES.path).get(piece) ?? piece;
  });
}

export function parseRobotsTxt(text: string): RobotsTxt | null {
  const groups: RobotsGroup[] = [];
  const sitemaps: string[] = [];
  let current: RobotsGroup | null = null;
  let lastWasAgent = false;
  let ruleCount = 0;
  for (const rawLine of text.split(/\r\n|\r|\n/)) {
    const hash = rawLine.indexOf("#");
    const line = (hash < 0 ? rawLine : rawLine.slice(0, hash)).trim();
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (key === "user-agent") {
      if (current === null || !lastWasAgent) {
        current = { agents: [], rules: [], crawlDelaySeconds: null };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (key === "sitemap") {
      if (value !== "" && sitemaps.length < ROBOTS_MAX_SITEMAPS) sitemaps.push(value);
    } else if ((key === "allow" || key === "disallow") && current !== null && value !== "") {
      ruleCount += 1;
      if (ruleCount > ROBOTS_MAX_RULES || value.length > ROBOTS_MAX_PATTERN_LENGTH) return null;
      current.rules.push({ allow: key === "allow", pattern: value });
    } else if (key === "crawl-delay" && current !== null && CRAWL_DELAY.test(value)) {
      const seconds = Number(value);
      current.crawlDelaySeconds = Math.max(current.crawlDelaySeconds ?? 0, seconds);
    }
  }
  return { groups, sitemaps };
}

const groupsFor = (robots: RobotsTxt, token: string): RobotsGroup[] => {
  const own = token.toLowerCase();
  const named = robots.groups.filter((g) => g.agents.includes(own));
  return named.length > 0 ? named : robots.groups.filter((g) => g.agents.includes("*"));
};

export function rulesFor(robots: RobotsTxt, token: string): RobotsRule[] {
  return groupsFor(robots, token).flatMap((g) => g.rules);
}

export function crawlDelayFor(robots: RobotsTxt, token: string): number | null {
  return groupsFor(robots, token).reduce<number | null>(
    (most, g) => (g.crawlDelaySeconds === null ? most : Math.max(most ?? 0, g.crawlDelaySeconds)),
    null,
  );
}

interface CompiledRule {
  allow: boolean;
  length: number;
  parts: string[];
  anchored: boolean;
}

const compile = (rule: RobotsRule): CompiledRule => {
  const anchored = rule.pattern.endsWith("$");
  const body = normalizeRobotsPath(anchored ? rule.pattern.slice(0, -1) : rule.pattern);
  const parts = body.split("*");
  return {
    allow: rule.allow,
    length: body.length + (anchored ? 1 : 0),
    parts: [
      parts[0] ?? "",
      ...parts.slice(1).filter((part, i, all) => part !== "" || i === all.length - 1),
    ],
    anchored,
  };
};

const matches = (rule: CompiledRule, path: string): boolean => {
  const [first = "", ...rest] = rule.parts;
  if (!path.startsWith(first)) return false;
  let at = first.length;
  if (rest.length === 0) return !rule.anchored || at === path.length;
  for (const part of rest.slice(0, -1)) {
    const found = path.indexOf(part, at);
    if (found < 0) return false;
    at = found + part.length;
  }
  const last = rest.at(-1) ?? "";
  if (rule.anchored) return path.length - last.length >= at && path.endsWith(last);
  return path.indexOf(last, at) >= 0;
};

export function robotsMatcher(rules: readonly RobotsRule[]): (url: URL) => boolean {
  const compiled = rules.map(compile);
  return (url) => {
    const path = normalizeRobotsPath(`${url.pathname}${url.search}`);
    let best: CompiledRule | null = null;
    for (const rule of compiled) {
      if (!matches(rule, path)) continue;
      if (best === null || rule.length > best.length || (rule.length === best.length && rule.allow))
        best = rule;
    }
    return best?.allow ?? true;
  };
}

export type RobotsRead =
  | {
      status: "parsed";
      httpStatus: number;
      robots: RobotsTxt;
      body: Buffer;
      contentType: string | null;
    }
  | { status: "missing"; httpStatus: number; robots: RobotsTxt }
  | { status: "too_large"; httpStatus: number; url: string }
  | { status: "unreachable"; httpStatus: number | null; url: string }
  | { status: "blocked"; httpStatus: number | null; url: string };

export async function readRobotsTxt(get: Get, origin: string): Promise<RobotsRead> {
  const url = new URL("/robots.txt", origin).href;
  const followed = await getFollowingRedirects(get, url, {
    maxHops: 5,
    allowed: (target) => (target.origin === new URL(origin).origin ? "ok" : "out_of_scope"),
  });
  const { last } = followed;
  if (isBlocked(last)) return { status: "blocked", httpStatus: last.status, url: last.url };
  const status = last.status;
  if (followed.stop !== null || status === null || status >= 500 || (status >= 300 && status < 400))
    return { status: "unreachable", httpStatus: status, url: last.url };
  if (status >= 400)
    return { status: "missing", httpStatus: status, robots: { groups: [], sitemaps: [] } };
  const body = last.body ?? Buffer.alloc(0);
  const whole = body.toString("utf8");
  const text = last.tooLarge
    ? whole.slice(0, Math.max(whole.lastIndexOf("\n"), whole.lastIndexOf("\r")) + 1)
    : whole;
  const robots = parseRobotsTxt(text);
  if (robots === null) return { status: "too_large", httpStatus: status, url: last.url };
  return { status: "parsed", httpStatus: status, robots, body, contentType: last.contentType };
}
