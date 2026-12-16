export const CRAWLER_ROBOTS_TOKEN = "SeoGeoAgentsCrawler";
export const CRAWLER_USER_AGENT = `${CRAWLER_ROBOTS_TOKEN}/1.0 (+https://github.com/3i4-tech/seo-geo-agents)`;

export type Request = <R>(call: (signal: AbortSignal) => Promise<R>) => Promise<R>;

export interface HttpGetOptions {
  accept: string;
  maxBytes: number;
  timeoutMs: number;
  wantsBody: (contentType: string | null) => boolean;
}

export interface Fetched {
  url: string;
  status: number | null;
  error: "timeout" | "network" | null;
  contentType: string | null;
  location: string | null;
  xRobotsTag: string | null;
  mitigated: boolean;
  body: Buffer | null;
  tooLarge: boolean;
}

export type Get = (url: string) => Promise<Fetched>;

const MITIGATION_HEADERS = ["cf-mitigated", "x-vercel-mitigated"];
const CHALLENGE_TITLE =
  /^\s*(just a moment|attention required|vercel security checkpoint|security check)/i;

export async function readCapped(
  body: ReadableStream<Uint8Array>,
  maxBytes: number,
): Promise<{ body: Buffer; tooLarge: boolean }> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return { body: Buffer.concat(chunks), tooLarge: false };
    if (size + value.byteLength > maxBytes) {
      chunks.push(value.subarray(0, maxBytes - size));
      await reader.cancel();
      return { body: Buffer.concat(chunks), tooLarge: true };
    }
    chunks.push(value);
    size += value.byteLength;
  }
}

export function httpGet(request: Request, url: string, options: HttpGetOptions): Promise<Fetched> {
  return request(async (signal) => {
    const failed = (error: Fetched["error"]): Fetched => ({
      url,
      status: null,
      error,
      contentType: null,
      location: null,
      xRobotsTag: null,
      mitigated: false,
      body: null,
      tooLarge: false,
    });
    try {
      const response = await fetch(url, {
        method: "GET",
        redirect: "manual",
        credentials: "omit",
        headers: { "user-agent": CRAWLER_USER_AGENT, accept: options.accept },
        signal: AbortSignal.any([signal, AbortSignal.timeout(options.timeoutMs)]),
      });
      const contentType = response.headers.get("content-type");
      const redirect = response.status >= 300 && response.status < 400;
      let read: { body: Buffer | null; tooLarge: boolean } = { body: null, tooLarge: false };
      if (response.body !== null) {
        if (!redirect && options.wantsBody(contentType))
          read = await readCapped(response.body, options.maxBytes);
        else await response.body.cancel();
      }
      return {
        url,
        status: response.status,
        error: null,
        contentType,
        location: response.headers.get("location"),
        xRobotsTag: response.headers.get("x-robots-tag"),
        mitigated: MITIGATION_HEADERS.some((name) => response.headers.has(name)),
        ...read,
      };
    } catch (error) {
      if (signal.aborted) throw error;
      return failed(
        error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")
          ? "timeout"
          : "network",
      );
    }
  });
}

export const isBlocked = (fetched: Fetched, title: string | null = null): boolean =>
  fetched.status === 403 ||
  fetched.status === 429 ||
  fetched.mitigated ||
  (title !== null && CHALLENGE_TITLE.test(title));

export interface Hop {
  url: string;
  status: number;
}

export interface Followed {
  hops: Hop[];
  last: Fetched;
  stop: "out_of_scope" | "disallowed" | "redirect_limit" | null;
  next: string | null;
}

export async function getFollowingRedirects(
  get: Get,
  url: string,
  options: { maxHops: number; allowed: (url: URL) => "ok" | "out_of_scope" | "disallowed" },
): Promise<Followed> {
  const hops: Hop[] = [];
  let current = url;
  for (;;) {
    const last = await get(current);
    const status = last.status;
    if (
      status === null ||
      status < 300 ||
      status >= 400 ||
      last.location === null ||
      isBlocked(last)
    )
      return { hops, last, stop: null, next: null };
    hops.push({ url: current, status });
    let target: URL;
    try {
      target = new URL(last.location, current);
    } catch {
      return { hops, last, stop: "out_of_scope", next: last.location };
    }
    target.hash = "";
    const verdict =
      target.protocol === "http:" || target.protocol === "https:"
        ? options.allowed(target)
        : "out_of_scope";
    if (verdict !== "ok") return { hops, last, stop: verdict, next: target.href };
    if (hops.length >= options.maxHops)
      return { hops, last, stop: "redirect_limit", next: target.href };
    current = target.href;
  }
}

export function decodeBody(body: Buffer, contentType: string | null): string {
  const charset = /charset\s*=\s*"?([\w.:-]+)/i.exec(contentType ?? "")?.[1];
  try {
    return new TextDecoder(charset ?? "utf-8").decode(body);
  } catch {
    return new TextDecoder("utf-8").decode(body);
  }
}
