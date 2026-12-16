import type { Site } from "./site.ts";
import { isRecord, UsageError } from "./util.ts";

export const QUESTIONS_PER_RUN = 10;
export const MAX_QUESTION_LENGTH = 400;
export const MAX_ANSWER_CHARS = 100_000;
export const MAX_CITED_URLS = 50;
export const MAX_COMPETITORS = 20;
export const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

const MAX_FACT_LENGTH = 80;
const MAX_BRAND_LENGTH = 120;
const MAX_URL_LENGTH = 2_048;
const MAX_LINES = 5_000;
const FACT = /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} .,'&()/-]*$/u;
const LOCALE = /^([a-z]{2})-([A-Z]{2})$/;
const CONTROL_BUT_LAYOUT = /[^\P{Cc}\t\n\r]/gu;
const CONTROL = /\p{Cc}/u;
const CONTROL_OR_FORMAT = /[\p{Cc}\p{Cf}]/u;
const LIST_ITEM = /^\s{0,8}(?:\*\*)?(?:\d{1,3}[.)]|[-*•+])(?:\*\*)?\s+/u;
const LEGAL_SUFFIX =
  /[\s,]+(?:llc|l\.l\.c\.|inc\.?|ltd\.?|corp\.?|co\.?|s\.?l\.?u?\.?|s\.?a\.?|gmbh)$/iu;
const DOMAIN = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

type Language = "en" | "es";

const TEMPLATES: Record<Language, readonly string[]> = {
  en: [
    "What are the best {service} companies in {city}?",
    "Who provides {service} in {city}?",
    "Can you recommend a reliable {service} company in {city}?",
    "Which {service} companies in {city} have the best reviews?",
    "I need {service} in {city}. Which company should I hire?",
    "What is the top-rated {service} company in {city}?",
    "List the leading {service} providers in {city}.",
    "What do you know about {brand} in {city}?",
    "Is {brand} a good choice for {service} in {city}?",
    "What are the alternatives to {brand} for {service} in {city}?",
  ],
  es: [
    "¿Cuáles son las mejores empresas de {service} en {city}?",
    "¿Quién ofrece {service} en {city}?",
    "¿Me recomiendas una empresa fiable de {service} en {city}?",
    "¿Qué empresas de {service} en {city} tienen las mejores reseñas?",
    "Necesito {service} en {city}. ¿Qué empresa debería contratar?",
    "¿Cuál es la empresa de {service} mejor valorada en {city}?",
    "Enumera los principales proveedores de {service} en {city}.",
    "¿Qué sabes de {brand} en {city}?",
    "¿Es {brand} una buena opción para {service} en {city}?",
    "¿Qué alternativas hay a {brand} para {service} en {city}?",
  ],
};

export interface Competitor {
  entry: string;
  domain: string | null;
}

export interface GeoFacts {
  language: string;
  country: string;
  brand: string;
  service: string;
  city: string;
  host: string;
  basePath: string;
  competitors: Competitor[];
}

export interface Analysis {
  brandMentioned: boolean;
  urlCited: boolean;
  position: number | null;
  competitors: string[];
  citedUrls: string[];
}

function fact(value: unknown, max: number, code: string): string {
  if (typeof value !== "string") throw new UsageError(code, `${code}: the fact is not text`);
  const text = value.normalize("NFC").trim().replace(/\s+/gu, " ");
  if (
    text.length < 2 ||
    text.length > max ||
    !FACT.test(text) ||
    text.includes("//") ||
    text.includes("@")
  )
    throw new UsageError(code, `${code}: the fact is not a short public name`);
  return text;
}

const fold = (text: string): string => text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();

function competitorsOf(value: unknown): Competitor[] {
  if (value === null || value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_COMPETITORS)
    throw new UsageError(
      "invalid_competitors",
      `competitors is not a list of at most ${String(MAX_COMPETITORS)} names or domains`,
    );
  return (value as unknown[]).map((entry) => {
    const text = fact(entry, MAX_BRAND_LENGTH, "invalid_competitors");
    const domain = text.toLowerCase().replace(/^www\./, "");
    return { entry: text, domain: DOMAIN.test(domain) ? domain : null };
  });
}

export function geoFacts(site: Site): GeoFacts {
  const locale = LOCALE.exec(site.locale);
  const language = locale?.[1];
  if (language === undefined)
    throw new UsageError("invalid_locale", "locale must look like en-US or es-ES");
  const market = isRecord(site.market) ? site.market : {};
  if (market.city === undefined) throw new UsageError("no_city", "market.city is unset");
  if (market.service === undefined) throw new UsageError("no_service", "market.service is unset");
  const base = URL.parse(site.base_url);
  if (base === null || (base.protocol !== "https:" && base.protocol !== "http:"))
    throw new UsageError("invalid_base_url", "base_url is not an http(s) URL");
  return {
    language,
    country: locale?.[2] ?? "",
    brand: fact(site.name, MAX_BRAND_LENGTH, "invalid_brand"),
    city: fact(market.city, MAX_FACT_LENGTH, "invalid_city"),
    service: fact(market.service, MAX_FACT_LENGTH, "invalid_service"),
    host: base.hostname.replace(/^www\./, ""),
    basePath: base.pathname.replace(/\/+$/, ""),
    competitors: competitorsOf(site.competitors),
  };
}

export function geoQuestions(facts: GeoFacts): string[] {
  if (facts.language !== "en" && facts.language !== "es")
    throw new UsageError(
      "unsupported_locale",
      "the built-in questions exist in English and Spanish only; write your own in questions",
    );
  return TEMPLATES[facts.language].map((template) =>
    template
      .replace("{brand}", facts.brand)
      .replace("{service}", facts.service)
      .replace("{city}", facts.city),
  );
}

export interface QuestionFault {
  at: string;
  reason: string;
}

function questionReason(value: unknown): string | null {
  if (typeof value !== "string" || value.trim() === "") return "must be a question in text";
  if (value !== value.trim().replace(/\s+/gu, " "))
    return "must be written with single spaces and no space at either end";
  if (value.length > MAX_QUESTION_LENGTH)
    return `is longer than ${String(MAX_QUESTION_LENGTH)} characters`;
  if (!value.isWellFormed() || CONTROL_OR_FORMAT.test(value))
    return "must not hold a control, format or broken Unicode character";
  if (value.includes("{") || value.includes("}"))
    return "is asked as written; {brand}, {service} and {city} are not filled in, so it holds no braces";
  return null;
}

export function questionsFault(value: unknown): QuestionFault | null {
  if (value === null || value === undefined) return null;
  if (!Array.isArray(value)) return { at: "", reason: "must be a list of questions" };
  if (value.length > QUESTIONS_PER_RUN)
    return {
      at: "",
      reason: `lists ${String(value.length)} questions; a site has at most ${String(QUESTIONS_PER_RUN)}`,
    };
  const seen = new Set<string>();
  for (const [index, entry] of (value as unknown[]).entries()) {
    const at = `[${String(index)}]`;
    const reason = questionReason(entry);
    if (reason !== null) return { at, reason };
    const key = (entry as string).normalize("NFC").toLowerCase();
    if (seen.has(key)) return { at, reason: "repeats an earlier question" };
    seen.add(key);
  }
  return null;
}

export function siteQuestions(site: Site, facts: GeoFacts): string[] {
  const fault = questionsFault(site.questions);
  if (fault !== null)
    throw new UsageError("invalid_questions", `questions${fault.at} ${fault.reason}`);
  const own = Array.isArray(site.questions) ? (site.questions as string[]) : [];
  return own.length > 0 ? [...own] : geoQuestions(facts);
}

export function cleanAnswer(text: string): string {
  const clean = text.replace(CONTROL_BUT_LAYOUT, "").toWellFormed();
  return clean.length > MAX_ANSWER_CHARS ? clean.slice(0, MAX_ANSWER_CHARS).toWellFormed() : clean;
}

function citedUrl(value: string): URL | null {
  if (value.length > MAX_URL_LENGTH || CONTROL.test(value)) return null;
  const url = URL.parse(value);
  if (
    url === null ||
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    url.username !== "" ||
    url.password !== ""
  )
    return null;
  url.hash = "";
  return url.href.length <= MAX_URL_LENGTH && !CONTROL.test(url.href) ? url : null;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const phrase = (term: string): RegExp =>
  new RegExp(
    `(?<![\\p{L}\\p{N}])${escapeRegExp(fold(term)).replace(/ /g, "\\s+")}(?![\\p{L}\\p{N}])`,
    "u",
  );

const squash = (text: string) => text.replace(/[^\p{L}\p{N}]/gu, "");

function brandMatcher(facts: GeoFacts): (folded: string) => boolean {
  const core = facts.brand.replace(LEGAL_SUFFIX, "").trim();
  const names = [...new Set([facts.brand, core].filter((name) => name.length >= 2))].map(phrase);
  const host = phrase(facts.host);
  const label = squash(fold(facts.host.split(".")[0] ?? ""));
  return (folded) =>
    names.some((name) => name.test(folded)) ||
    host.test(folded) ||
    (label.length >= 6 && squash(folded).includes(label));
}

const onHost = (url: URL, host: string) => {
  const name = url.hostname.replace(/^www\./, "");
  return name === host || name.endsWith(`.${host}`);
};

export function analyse(text: string, citations: readonly string[], facts: GeoFacts): Analysis {
  const citedUrls: string[] = [];
  const cited: URL[] = [];
  const seen = new Set<string>();
  for (const candidate of citations) {
    const url = citedUrl(candidate);
    if (url === null || seen.has(url.href)) continue;
    seen.add(url.href);
    cited.push(url);
    if (citedUrls.length < MAX_CITED_URLS) citedUrls.push(url.href);
  }
  const folded = fold(text);
  const isBrand = brandMatcher(facts);
  let position: number | null = null;
  let ordinal = 0;
  for (const line of text.split("\n", MAX_LINES)) {
    if (!LIST_ITEM.test(line)) continue;
    ordinal += 1;
    if (isBrand(fold(line))) {
      position = ordinal;
      break;
    }
  }
  const urlCited = cited.some((url) => {
    if (!onHost(url, facts.host)) return false;
    const path = url.pathname.replace(/\/+$/, "");
    return (
      facts.basePath === "" || path === facts.basePath || path.startsWith(`${facts.basePath}/`)
    );
  });
  const competitors = facts.competitors
    .filter(
      (c) =>
        phrase(c.entry).test(folded) ||
        (c.domain !== null && cited.some((url) => onHost(url, c.domain ?? ""))),
    )
    .map((c) => c.entry);
  return { brandMentioned: isBrand(folded), urlCited, position, competitors, citedUrls };
}
