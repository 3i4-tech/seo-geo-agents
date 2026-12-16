// src/ai-check.ts
import { existsSync as existsSync2, readFileSync as readFileSync2 } from "node:fs";
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { dirname as dirname2, join as join2 } from "node:path";
import { parseArgs } from "node:util";

// src/lib/ai-check.ts
import { setTimeout as delay } from "node:timers/promises";

// src/lib/util.ts
var isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

class UsageError extends Error {
  code;
  constructor(code, message) {
    super(message);
    this.name = "UsageError";
    this.code = code;
  }
}

// src/lib/geo.ts
var QUESTIONS_PER_RUN = 10;
var MAX_QUESTION_LENGTH = 400;
var MAX_ANSWER_CHARS = 1e5;
var MAX_CITED_URLS = 50;
var MAX_COMPETITORS = 20;
var MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
var MAX_FACT_LENGTH = 80;
var MAX_BRAND_LENGTH = 120;
var MAX_URL_LENGTH = 2048;
var MAX_LINES = 5000;
var FACT = /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} .,'&()/-]*$/u;
var LOCALE = /^([a-z]{2})-([A-Z]{2})$/;
var CONTROL_BUT_LAYOUT = /[^\P{Cc}\t\n\r]/gu;
var CONTROL = /\p{Cc}/u;
var CONTROL_OR_FORMAT = /[\p{Cc}\p{Cf}]/u;
var LIST_ITEM = /^\s{0,8}(?:\*\*)?(?:\d{1,3}[.)]|[-*•+])(?:\*\*)?\s+/u;
var LEGAL_SUFFIX = /[\s,]+(?:llc|l\.l\.c\.|inc\.?|ltd\.?|corp\.?|co\.?|s\.?l\.?u?\.?|s\.?a\.?|gmbh)$/iu;
var DOMAIN = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
var TEMPLATES = {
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
    "What are the alternatives to {brand} for {service} in {city}?"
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
    "¿Qué alternativas hay a {brand} para {service} en {city}?"
  ]
};
function fact(value, max, code) {
  if (typeof value !== "string")
    throw new UsageError(code, `${code}: the fact is not text`);
  const text = value.normalize("NFC").trim().replace(/\s+/gu, " ");
  if (text.length < 2 || text.length > max || !FACT.test(text) || text.includes("//") || text.includes("@"))
    throw new UsageError(code, `${code}: the fact is not a short public name`);
  return text;
}
var fold = (text) => text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
function competitorsOf(value) {
  if (value === null || value === undefined)
    return [];
  if (!Array.isArray(value) || value.length > MAX_COMPETITORS)
    throw new UsageError("invalid_competitors", `competitors is not a list of at most ${String(MAX_COMPETITORS)} names or domains`);
  return value.map((entry) => {
    const text = fact(entry, MAX_BRAND_LENGTH, "invalid_competitors");
    const domain = text.toLowerCase().replace(/^www\./, "");
    return { entry: text, domain: DOMAIN.test(domain) ? domain : null };
  });
}
function geoFacts(site) {
  const locale = LOCALE.exec(site.locale);
  const language = locale?.[1];
  if (language === undefined)
    throw new UsageError("invalid_locale", "locale must look like en-US or es-ES");
  const market = isRecord(site.market) ? site.market : {};
  if (market.city === undefined)
    throw new UsageError("no_city", "market.city is unset");
  if (market.service === undefined)
    throw new UsageError("no_service", "market.service is unset");
  const base = URL.parse(site.base_url);
  if (base === null || base.protocol !== "https:" && base.protocol !== "http:")
    throw new UsageError("invalid_base_url", "base_url is not an http(s) URL");
  return {
    language,
    country: locale?.[2] ?? "",
    brand: fact(site.name, MAX_BRAND_LENGTH, "invalid_brand"),
    city: fact(market.city, MAX_FACT_LENGTH, "invalid_city"),
    service: fact(market.service, MAX_FACT_LENGTH, "invalid_service"),
    host: base.hostname.replace(/^www\./, ""),
    basePath: base.pathname.replace(/\/+$/, ""),
    competitors: competitorsOf(site.competitors)
  };
}
function geoQuestions(facts) {
  if (facts.language !== "en" && facts.language !== "es")
    throw new UsageError("unsupported_locale", "the built-in questions exist in English and Spanish only; write your own in questions");
  return TEMPLATES[facts.language].map((template) => template.replace("{brand}", facts.brand).replace("{service}", facts.service).replace("{city}", facts.city));
}
function questionReason(value) {
  if (typeof value !== "string" || value.trim() === "")
    return "must be a question in text";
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
function questionsFault(value) {
  if (value === null || value === undefined)
    return null;
  if (!Array.isArray(value))
    return { at: "", reason: "must be a list of questions" };
  if (value.length > QUESTIONS_PER_RUN)
    return {
      at: "",
      reason: `lists ${String(value.length)} questions; a site has at most ${String(QUESTIONS_PER_RUN)}`
    };
  const seen = new Set;
  for (const [index, entry] of value.entries()) {
    const at = `[${String(index)}]`;
    const reason = questionReason(entry);
    if (reason !== null)
      return { at, reason };
    const key = entry.normalize("NFC").toLowerCase();
    if (seen.has(key))
      return { at, reason: "repeats an earlier question" };
    seen.add(key);
  }
  return null;
}
function siteQuestions(site, facts) {
  const fault = questionsFault(site.questions);
  if (fault !== null)
    throw new UsageError("invalid_questions", `questions${fault.at} ${fault.reason}`);
  const own = Array.isArray(site.questions) ? site.questions : [];
  return own.length > 0 ? [...own] : geoQuestions(facts);
}
function cleanAnswer(text) {
  const clean = text.replace(CONTROL_BUT_LAYOUT, "").toWellFormed();
  return clean.length > MAX_ANSWER_CHARS ? clean.slice(0, MAX_ANSWER_CHARS).toWellFormed() : clean;
}
function citedUrl(value) {
  if (value.length > MAX_URL_LENGTH || CONTROL.test(value))
    return null;
  const url = URL.parse(value);
  if (url === null || url.protocol !== "https:" && url.protocol !== "http:" || url.username !== "" || url.password !== "")
    return null;
  url.hash = "";
  return url.href.length <= MAX_URL_LENGTH && !CONTROL.test(url.href) ? url : null;
}
var escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
var phrase = (term) => new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(fold(term)).replace(/ /g, "\\s+")}(?![\\p{L}\\p{N}])`, "u");
var squash = (text) => text.replace(/[^\p{L}\p{N}]/gu, "");
function brandMatcher(facts) {
  const core = facts.brand.replace(LEGAL_SUFFIX, "").trim();
  const names = [...new Set([facts.brand, core].filter((name) => name.length >= 2))].map(phrase);
  const host = phrase(facts.host);
  const label = squash(fold(facts.host.split(".")[0] ?? ""));
  return (folded) => names.some((name) => name.test(folded)) || host.test(folded) || label.length >= 6 && squash(folded).includes(label);
}
var onHost = (url, host) => {
  const name = url.hostname.replace(/^www\./, "");
  return name === host || name.endsWith(`.${host}`);
};
function analyse(text, citations, facts) {
  const citedUrls = [];
  const cited = [];
  const seen = new Set;
  for (const candidate of citations) {
    const url = citedUrl(candidate);
    if (url === null || seen.has(url.href))
      continue;
    seen.add(url.href);
    cited.push(url);
    if (citedUrls.length < MAX_CITED_URLS)
      citedUrls.push(url.href);
  }
  const folded = fold(text);
  const isBrand = brandMatcher(facts);
  let position = null;
  let ordinal = 0;
  for (const line of text.split(`
`, MAX_LINES)) {
    if (!LIST_ITEM.test(line))
      continue;
    ordinal += 1;
    if (isBrand(fold(line))) {
      position = ordinal;
      break;
    }
  }
  const urlCited = cited.some((url) => {
    if (!onHost(url, facts.host))
      return false;
    const path = url.pathname.replace(/\/+$/, "");
    return facts.basePath === "" || path === facts.basePath || path.startsWith(`${facts.basePath}/`);
  });
  const competitors = facts.competitors.filter((c) => phrase(c.entry).test(folded) || c.domain !== null && cited.some((url) => onHost(url, c.domain ?? ""))).map((c) => c.entry);
  return { brandMentioned: isBrand(folded), urlCited, position, competitors, citedUrls };
}

// src/lib/geo-engines.ts
var MAX_OUTPUT_TOKENS = 2048;
var MAX_SEARCHES = 3;
var ASSUMED_INPUT_TOKENS = 60000;
var MAX_CALL_MICRO_USD = 1e6;
var MAX_TOKENS = 1e7;
var MAX_ITEMS = 500;
var MAX_CITATIONS_SCANNED = 2000;

class Malformed extends Error {
  constructor() {
    super("malformed engine answer");
    this.name = "Malformed";
  }
}
var count = (value, max = MAX_TOKENS) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= max ? value : null;
var list = (value) => {
  if (value === undefined || value === null)
    return [];
  if (!Array.isArray(value))
    throw new Malformed;
  return value.slice(0, MAX_ITEMS);
};
var records = (value) => list(value).filter(isRecord);
var usageOf = (input, output, searches) => {
  const inputTokens = count(input);
  const outputTokens = count(output);
  return inputTokens === null || outputTokens === null ? null : { inputTokens, outputTokens, searches: Math.min(searches, 1000) };
};
var sum = (...values) => {
  let total = 0;
  for (const value of values) {
    if (value === undefined || value === null)
      continue;
    const n = count(value);
    if (n === null)
      return null;
    total += n;
  }
  return total;
};
function errorOf(json) {
  const error = isRecord(json) && isRecord(json.error) ? json.error : {};
  const text = (value) => typeof value === "string" ? value.slice(0, 200) : "";
  const reasons = records(Array.isArray(error.details) ? error.details : []).map((detail) => text(detail.reason)).filter((reason) => reason !== "");
  return { type: text(error.type), code: text(error.code), status: text(error.status), reasons };
}
function commonStop(status) {
  if (status === 401)
    return "credentials_rejected";
  if (status === 402)
    return "billing_error";
  if (status === 403)
    return "access_denied";
  if (status === 404)
    return "model_not_found";
  if (status >= 400 && status < 500 && status !== 408 && status !== 409 && status !== 429)
    return "request_refused";
  return null;
}
var textCitations = (annotations, into) => {
  for (const note of records(annotations)) {
    if (into.length >= MAX_CITATIONS_SCANNED)
      return;
    if (note.type === "url_citation" && typeof note.url === "string")
      into.push(note.url);
  }
};
var openai = {
  name: "openai",
  keyEnv: "GEO_OPENAI_API_KEY",
  modelEnv: "GEO_OPENAI_MODEL",
  defaultModel: "gpt-6-luna",
  versionEnv: null,
  defaultVersion: null,
  models: {
    "gpt-6-luna": { inputPerMTok: 0.1, outputPerMTok: 0.5, perSearch: 0.01 }
  },
  assumedSearches: MAX_SEARCHES,
  request: ({ question, model, key, city, country }) => ({
    url: "https://api.openai.com/v1/responses",
    headers: { authorization: `Bearer ${key}` },
    body: {
      model,
      input: question,
      tools: [{ type: "web_search", user_location: { type: "approximate", city, country } }],
      max_output_tokens: MAX_OUTPUT_TOKENS,
      max_tool_calls: MAX_SEARCHES,
      store: false
    }
  }),
  parse(json) {
    if (!isRecord(json) || !Array.isArray(json.output))
      throw new Malformed;
    let text = "";
    let searches = 0;
    const citations = [];
    for (const item of records(json.output)) {
      if (item.type === "web_search_call")
        searches += 1;
      if (item.type !== "message")
        continue;
      for (const part of records(item.content)) {
        if (part.type !== "output_text")
          continue;
        if (typeof part.text !== "string")
          throw new Malformed;
        text += part.text;
        textCitations(part.annotations, citations);
      }
    }
    const usage = isRecord(json.usage) ? json.usage : {};
    return {
      text,
      citations,
      usage: usageOf(usage.input_tokens, usage.output_tokens, searches),
      reportedUsd: null,
      finished: json.status === "completed" || json.status === "incomplete"
    };
  },
  accountStop(status, json) {
    const { type, code } = errorOf(json);
    if (status === 429 && (type === "insufficient_quota" || code === "insufficient_quota"))
      return "quota_exhausted";
    if (code === "credit_balance_exhausted")
      return "quota_exhausted";
    return commonStop(status);
  }
};
var GEMINI_REDIRECT_HOST = "vertexaisearch.cloud.google.com";
var BARE_DOMAIN = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
var gemini = {
  name: "gemini",
  keyEnv: "GEO_GEMINI_API_KEY",
  modelEnv: "GEO_GEMINI_MODEL",
  defaultModel: "gemini-3.5-flash-lite",
  versionEnv: null,
  defaultVersion: null,
  models: {
    "gemini-3.5-flash-lite": { inputPerMTok: 0.3, outputPerMTok: 2.5, perSearch: 0.014 }
  },
  assumedSearches: 5,
  request: ({ question, model, key }) => ({
    url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    headers: { "x-goog-api-key": key },
    body: {
      contents: [{ role: "user", parts: [{ text: question }] }],
      tools: [{ google_search: {} }],
      generationConfig: { maxOutputTokens: MAX_OUTPUT_TOKENS }
    }
  }),
  parse(json) {
    if (!isRecord(json))
      throw new Malformed;
    const candidates = list(json.candidates);
    const usage = isRecord(json.usageMetadata) ? json.usageMetadata : {};
    const candidate = candidates[0];
    if (candidate === undefined) {
      if (isRecord(json.promptFeedback) && typeof json.promptFeedback.blockReason === "string")
        return { text: "", citations: [], usage: null, reportedUsd: null, finished: true };
      throw new Malformed;
    }
    if (!isRecord(candidate))
      throw new Malformed;
    let text = "";
    const content = isRecord(candidate.content) ? candidate.content : {};
    for (const part of records(content.parts)) {
      if (part.thought === true || part.text === undefined)
        continue;
      if (typeof part.text !== "string")
        throw new Malformed;
      text += part.text;
    }
    const grounding = isRecord(candidate.groundingMetadata) ? candidate.groundingMetadata : {};
    const citations = [];
    for (const chunk of records(grounding.groundingChunks)) {
      if (citations.length >= MAX_CITATIONS_SCANNED)
        break;
      const web = isRecord(chunk.web) ? chunk.web : {};
      if (typeof web.uri !== "string")
        continue;
      const host = URL.parse(web.uri)?.hostname;
      if (host !== GEMINI_REDIRECT_HOST)
        citations.push(web.uri);
      else if (typeof web.title === "string" && BARE_DOMAIN.test(web.title))
        citations.push(`https://${web.title}/`);
    }
    return {
      text,
      citations,
      usage: usageOf(sum(usage.promptTokenCount, usage.toolUsePromptTokenCount), sum(usage.candidatesTokenCount, usage.thoughtsTokenCount), list(grounding.webSearchQueries).length),
      reportedUsd: null,
      finished: true
    };
  },
  accountStop(status, json) {
    const { reasons, status: state } = errorOf(json);
    if (reasons.includes("API_KEY_INVALID") || reasons.includes("API_KEY_EXPIRED"))
      return "credentials_rejected";
    if (status === 429 && state === "RESOURCE_EXHAUSTED" && reasons.includes("BILLING_DISABLED"))
      return "billing_error";
    return commonStop(status);
  }
};
var claude = {
  name: "claude",
  keyEnv: "GEO_ANTHROPIC_API_KEY",
  modelEnv: "GEO_CLAUDE_MODEL",
  defaultModel: "claude-haiku-5-5",
  versionEnv: "GEO_ANTHROPIC_VERSION",
  defaultVersion: "2026-10-21",
  models: {
    "claude-haiku-5-5": {
      inputPerMTok: 0.1,
      outputPerMTok: 0.5,
      perSearch: 0.01,
      longContext: { aboveInputTokens: 1e5, inputPerMTok: 0.5, outputPerMTok: 2.5 }
    },
    "claude-sonnet-5-5": { inputPerMTok: 2, outputPerMTok: 10, perSearch: 0.01 }
  },
  assumedSearches: MAX_SEARCHES,
  request: ({ question, model, key, version, city, country }) => ({
    url: "https://api.anthropic.com/v1/messages",
    headers: { "x-api-key": key, "anthropic-version": version ?? "" },
    body: {
      model,
      max_tokens: MAX_OUTPUT_TOKENS,
      messages: [{ role: "user", content: question }],
      tools: [
        {
          type: "web_search_20250305",
          name: "web_search",
          max_uses: MAX_SEARCHES,
          user_location: { type: "approximate", city, country }
        }
      ]
    }
  }),
  parse(json) {
    if (!isRecord(json) || !Array.isArray(json.content))
      throw new Malformed;
    const blocks = records(json.content);
    const lastResult = blocks.findLastIndex((block) => block.type === "web_search_tool_result");
    let text = "";
    const citations = [];
    for (const block of blocks.slice(lastResult + 1)) {
      if (block.type !== "text")
        continue;
      if (typeof block.text !== "string")
        throw new Malformed;
      text += block.text;
      for (const cite of records(block.citations)) {
        if (citations.length >= MAX_CITATIONS_SCANNED)
          break;
        if (cite.type === "web_search_result_location" && typeof cite.url === "string")
          citations.push(cite.url);
      }
    }
    const usage = isRecord(json.usage) ? json.usage : {};
    const tools = isRecord(usage.server_tool_use) ? usage.server_tool_use : {};
    return {
      text,
      citations,
      usage: usageOf(sum(usage.input_tokens, usage.cache_creation_input_tokens, usage.cache_read_input_tokens), usage.output_tokens, count(tools.web_search_requests, 1000) ?? 0),
      reportedUsd: null,
      finished: json.stop_reason === "end_turn" || json.stop_reason === "max_tokens"
    };
  },
  accountStop: (status) => commonStop(status)
};
var perplexity = {
  name: "perplexity",
  keyEnv: "GEO_PERPLEXITY_API_KEY",
  modelEnv: "GEO_PERPLEXITY_MODEL",
  defaultModel: "perplexity/sonar",
  versionEnv: null,
  defaultVersion: null,
  models: {
    "perplexity/sonar": { inputPerMTok: 0.25, outputPerMTok: 2.5, perSearch: 0.0025 }
  },
  assumedSearches: MAX_SEARCHES,
  request: ({ question, model, key, city, country }) => ({
    url: "https://api.perplexity.ai/v1/agent",
    headers: { authorization: `Bearer ${key}` },
    body: {
      model,
      input: question,
      tools: [{ type: "web_search", max_results: 10, user_location: { city, country } }],
      max_output_tokens: MAX_OUTPUT_TOKENS,
      max_steps: MAX_SEARCHES
    }
  }),
  parse(json) {
    if (!isRecord(json) || !Array.isArray(json.output))
      throw new Malformed;
    let text = "";
    let resultSearches = 0;
    const citations = [];
    const sources = [];
    for (const item of records(json.output)) {
      if (item.type === "search_results") {
        resultSearches += 1;
        for (const result of records(item.results)) {
          if (sources.length >= MAX_CITATIONS_SCANNED)
            break;
          if (typeof result.url === "string")
            sources.push(result.url);
        }
      }
      if (item.type !== "message")
        continue;
      for (const part of records(item.content)) {
        if (part.type !== "output_text")
          continue;
        if (typeof part.text !== "string")
          throw new Malformed;
        text += part.text;
        textCitations(part.annotations, citations);
      }
    }
    const usage = isRecord(json.usage) ? json.usage : {};
    const details = isRecord(usage.tool_calls_details) ? usage.tool_calls_details : {};
    const invoked = (name) => isRecord(details[name]) ? count(details[name].invocation, 1000) ?? 0 : 0;
    const cost = isRecord(usage.cost) ? usage.cost.total_cost : undefined;
    return {
      text,
      citations: [...citations, ...sources],
      usage: usageOf(usage.input_tokens, usage.output_tokens, Math.max(invoked("search_web") + invoked("web_search"), resultSearches)),
      reportedUsd: typeof cost === "number" && Number.isFinite(cost) && cost >= 0 && cost <= 1000 ? cost : null,
      finished: json.status === "completed" || json.status === "incomplete"
    };
  },
  accountStop: (status) => commonStop(status)
};
var ENGINES = { openai, gemini, claude, perplexity };
function callMicroUsd(price, usage, reportedUsd) {
  const tier = price.longContext !== undefined && usage.inputTokens > price.longContext.aboveInputTokens ? price.longContext : price;
  const usd = usage.inputTokens * tier.inputPerMTok / 1e6 + usage.outputTokens * tier.outputPerMTok / 1e6 + usage.searches * price.perSearch;
  const reported = reportedUsd === null ? 0 : reportedUsd;
  return Math.min(MAX_CALL_MICRO_USD, Math.round(Math.max(usd, reported) * 1e6));
}
var estimateMicroUsd = (engine, price) => callMicroUsd(price, {
  inputTokens: ASSUMED_INPUT_TOKENS,
  outputTokens: MAX_OUTPUT_TOKENS,
  searches: engine.assumedSearches
}, null);

// src/lib/http-get.ts
var CRAWLER_ROBOTS_TOKEN = "SeoGeoAgentsCrawler";
var CRAWLER_USER_AGENT = `${CRAWLER_ROBOTS_TOKEN}/1.0 (+https://github.com/3i4-tech/seo-geo-agents)`;
var MITIGATION_HEADERS = ["cf-mitigated", "x-vercel-mitigated"];
var CHALLENGE_TITLE = /^\s*(just a moment|attention required|vercel security checkpoint|security check)/i;
async function readCapped(body, maxBytes) {
  const reader = body.getReader();
  const chunks = [];
  let size = 0;
  for (;; ) {
    const { done, value } = await reader.read();
    if (done)
      return { body: Buffer.concat(chunks), tooLarge: false };
    if (size + value.byteLength > maxBytes) {
      chunks.push(value.subarray(0, maxBytes - size));
      await reader.cancel();
      return { body: Buffer.concat(chunks), tooLarge: true };
    }
    chunks.push(value);
    size += value.byteLength;
  }
}
function httpGet(request, url, options) {
  return request(async (signal) => {
    const failed = (error) => ({
      url,
      status: null,
      error,
      contentType: null,
      location: null,
      xRobotsTag: null,
      mitigated: false,
      body: null,
      tooLarge: false
    });
    try {
      const response = await fetch(url, {
        method: "GET",
        redirect: "manual",
        credentials: "omit",
        headers: { "user-agent": CRAWLER_USER_AGENT, accept: options.accept },
        signal: AbortSignal.any([signal, AbortSignal.timeout(options.timeoutMs)])
      });
      const contentType = response.headers.get("content-type");
      const redirect = response.status >= 300 && response.status < 400;
      let read = { body: null, tooLarge: false };
      if (response.body !== null) {
        if (!redirect && options.wantsBody(contentType))
          read = await readCapped(response.body, options.maxBytes);
        else
          await response.body.cancel();
      }
      return {
        url,
        status: response.status,
        error: null,
        contentType,
        location: response.headers.get("location"),
        xRobotsTag: response.headers.get("x-robots-tag"),
        mitigated: MITIGATION_HEADERS.some((name) => response.headers.has(name)),
        ...read
      };
    } catch (error) {
      if (signal.aborted)
        throw error;
      return failed(error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError") ? "timeout" : "network");
    }
  });
}
var isBlocked = (fetched, title = null) => fetched.status === 403 || fetched.status === 429 || fetched.mitigated || title !== null && CHALLENGE_TITLE.test(title);
async function getFollowingRedirects(get, url, options) {
  const hops = [];
  let current = url;
  for (;; ) {
    const last = await get(current);
    const status = last.status;
    if (status === null || status < 300 || status >= 400 || last.location === null || isBlocked(last))
      return { hops, last, stop: null, next: null };
    hops.push({ url: current, status });
    let target;
    try {
      target = new URL(last.location, current);
    } catch {
      return { hops, last, stop: "out_of_scope", next: last.location };
    }
    target.hash = "";
    const verdict = target.protocol === "http:" || target.protocol === "https:" ? options.allowed(target) : "out_of_scope";
    if (verdict !== "ok")
      return { hops, last, stop: verdict, next: target.href };
    if (hops.length >= options.maxHops)
      return { hops, last, stop: "redirect_limit", next: target.href };
    current = target.href;
  }
}
function decodeBody(body, contentType) {
  const charset = /charset\s*=\s*"?([\w.:-]+)/i.exec(contentType ?? "")?.[1];
  try {
    return new TextDecoder(charset ?? "utf-8").decode(body);
  } catch {
    return new TextDecoder("utf-8").decode(body);
  }
}

// src/lib/ai-check.ts
var MODEL = /^[a-z0-9][a-z0-9._/-]{0,79}$/;
var API_VERSION = /^\d{4}-\d{2}-\d{2}$/;
var MAX_FAILURES_IN_A_ROW = 3;
function spendCapMicroUsd(env) {
  const text = env.GEO_MAX_USD_PER_RUN?.trim() ?? "";
  if (text === "")
    return 1e6;
  const usd = /^\d{1,2}(\.\d{1,6})?$/.test(text) ? Number(text) : Number.NaN;
  if (!(usd > 0 && usd <= 10))
    throw new UsageError("invalid_spend_cap", "GEO_MAX_USD_PER_RUN must be a USD amount above 0 and at most 10");
  return Math.round(usd * 1e6);
}
var enginesWithKey = (env) => Object.keys(ENGINES).filter((name) => (env[ENGINES[name].keyEnv]?.trim() ?? "") !== "");
function pricedModel(engine, env) {
  const model = env[engine.modelEnv]?.trim() || engine.defaultModel;
  if (!MODEL.test(model))
    throw new UsageError("invalid_model", `${engine.modelEnv} is not a model id`);
  const price = Object.hasOwn(engine.models, model) ? engine.models[model] : undefined;
  if (price === undefined)
    throw new UsageError("unpriced_model", `${engine.modelEnv} names a model with no price`);
  return { model, price };
}
function estimateLines(names, count, env) {
  const withKey = new Set(enginesWithKey(env));
  return names.map((name) => {
    const engine = ENGINES[name];
    const { model, price } = pricedModel(engine, env);
    const most = estimateMicroUsd(engine, price) * count / 1e6;
    const key = withKey.has(name) ? "" : `; no key set (${engine.keyEnv}), so it would not run`;
    return `${name}: at most about $${most.toFixed(2)} (${model})${key}`;
  });
}
function setup(engine, env) {
  const key = env[engine.keyEnv]?.trim() ?? "";
  if (key === "")
    throw new UsageError("missing_api_key", `${engine.keyEnv} is unset`);
  if (/[\p{Cc}\s]/u.test(key))
    throw new UsageError("invalid_api_key", `${engine.keyEnv} is not a single token`);
  const { model, price } = pricedModel(engine, env);
  let version = null;
  if (engine.versionEnv !== null) {
    version = env[engine.versionEnv]?.trim() || engine.defaultVersion;
    if (version === null || !API_VERSION.test(version))
      throw new UsageError("invalid_api_version", `${engine.versionEnv} is not a date`);
  }
  return { key, model, price, version };
}
async function checkEngine(name, site, options) {
  const engine = ENGINES[name];
  const cap = spendCapMicroUsd(options.env);
  const { key, model, price, version } = setup(engine, options.env);
  const facts = geoFacts(site);
  const questions = siteQuestions(site, facts);
  const checkedOn = new Date((options.now ?? Date.now)()).toISOString().slice(0, 10);
  const done = new Set(options.stored.filter((row) => row.engine === name && row.checked_on === checkedOn).map((row) => row.prompt));
  const todo = questions.filter((question) => !done.has(question));
  const waits = options.retryWaitsMs ?? [5000, 20000];
  const estimate = estimateMicroUsd(engine, price);
  const rows = [];
  let spent = 0;
  const once = async (question) => {
    const { url, headers, body } = engine.request({
      question,
      model,
      key,
      version,
      city: facts.city,
      country: facts.country
    });
    let status;
    let text;
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { ...headers, accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(options.requestTimeoutMs ?? 120000)
      });
      status = response.status;
      const read = response.body === null ? { body: Buffer.alloc(0), tooLarge: false } : await readCapped(response.body, MAX_RESPONSE_BYTES);
      if (read.tooLarge) {
        spent += estimate;
        return { kind: "failed", code: "response_too_large", transient: false };
      }
      text = read.body.toString("utf8");
    } catch {
      spent += estimate;
      return { kind: "failed", code: "request_failed", transient: true };
    }
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    if (status < 200 || status >= 300) {
      const stop = engine.accountStop(status, json);
      if (stop !== null)
        return { kind: "stop", code: stop };
      if (status === 429)
        return { kind: "failed", code: "rate_limited", transient: true };
      if (status >= 500)
        return { kind: "failed", code: "provider_error", transient: true };
      return { kind: "stop", code: "request_refused" };
    }
    let parsed;
    try {
      parsed = engine.parse(json);
    } catch (error) {
      if (!(error instanceof Malformed))
        throw error;
      spent += estimate;
      return { kind: "failed", code: "malformed_response", transient: false };
    }
    const micros = parsed.usage === null ? estimate : callMicroUsd(price, parsed.usage, parsed.reportedUsd);
    spent += micros;
    if (!parsed.finished)
      return { kind: "failed", code: "answer_incomplete", transient: false };
    const answer = cleanAnswer(parsed.text);
    if (answer.trim() === "")
      return { kind: "failed", code: "empty_answer", transient: false };
    const found = analyse(answer, parsed.citations, facts);
    return {
      kind: "answer",
      row: {
        engine: name,
        model,
        checked_on: checkedOn,
        prompt: question,
        brand_mentioned: found.brandMentioned,
        url_cited: found.urlCited,
        position: found.position,
        competitors_mentioned: found.competitors,
        cost_usd: micros / 1e6
      }
    };
  };
  const ask = async (question) => {
    for (let attempt = 0;; attempt += 1) {
      const result = await once(question);
      const wait = waits[attempt];
      if (result.kind !== "failed" || !result.transient || wait === undefined)
        return result;
      if (spent + estimate > cap)
        return { kind: "stop", code: "spend_cap_reached" };
      await delay(wait);
    }
  };
  let stop = null;
  let issue = null;
  let failures = 0;
  for (const question of todo) {
    if (spent + estimate > cap) {
      stop = "spend_cap_reached";
      break;
    }
    const result = await ask(question);
    if (result.kind === "stop") {
      stop = result.code;
      break;
    }
    if (result.kind === "answer") {
      rows.push(result.row);
      failures = 0;
      continue;
    }
    issue ??= result.code;
    failures += 1;
    if (failures >= MAX_FAILURES_IN_A_ROW) {
      stop = result.code;
      break;
    }
  }
  return {
    rows,
    spentUsd: spent / 1e6,
    questions: questions.length,
    alreadyStored: questions.length - todo.length,
    stop: stop ?? issue
  };
}
function summarise(rows) {
  const months = {};
  for (const row of rows) {
    const month = months[row.checked_on.slice(0, 7)] ??= {};
    const engine = month[row.engine] ??= {
      answers: 0,
      brand_mentioned: 0,
      url_cited: 0,
      positions: [],
      competitors: {}
    };
    engine.answers += 1;
    if (row.brand_mentioned)
      engine.brand_mentioned += 1;
    if (row.url_cited)
      engine.url_cited += 1;
    if (row.position !== null)
      engine.positions.push(row.position);
    for (const name of row.competitors_mentioned)
      engine.competitors[name] = (engine.competitors[name] ?? 0) + 1;
  }
  return months;
}

// src/lib/site.ts
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
var SITE_FILE = join("seo", "site.json");
function findSiteFile(from) {
  for (let dir = resolve(from);; dir = dirname(dir)) {
    const file = join(dir, SITE_FILE);
    if (existsSync(file))
      return file;
    if (dirname(dir) === dir)
      throw new UsageError("no_site_file", `no ${SITE_FILE} here or above; run /seo-geo:setup`);
  }
}
function readSite(file) {
  let value;
  try {
    value = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new UsageError("invalid_site_file", `${file} is missing or not valid JSON`);
  }
  if (!isRecord(value))
    throw new UsageError("invalid_site_file", `${file} is not an object`);
  for (const key of ["name", "base_url", "locale"])
    if (typeof value[key] !== "string" || value[key].trim() === "")
      throw new UsageError("invalid_site_file", `${file}: "${key}" is required`);
  const site = value;
  const url = URL.parse(site.base_url);
  if (url === null || url.protocol !== "https:" && url.protocol !== "http:")
    throw new UsageError("invalid_base_url", `${file}: "base_url" is not an http(s) URL`);
  return site;
}

// src/ai-check.ts
var NAMES = Object.keys(ENGINES);
var USAGE = `seo-ai-check [--engine <${NAMES.join("|")}>]... [--dry-run]

Asks each AI engine that has a key the site's questions, with web search on, and appends to
seo/data/ai-checks.ndjson whether each answer names the brand, cites the site and names
competitors; counts per month and engine go to ai-summary.json. The answers are not kept. Each call is billed to your account.

--dry-run calls nothing: it prints the questions and the most each engine may cost, with or
without a key.

Keys: ${NAMES.map((n) => ENGINES[n].keyEnv).join(", ")}
Cap per engine and run: GEO_MAX_USD_PER_RUN (1 USD when unset).`;
async function main() {
  const { values } = parseArgs({
    options: {
      engine: { type: "string", multiple: true },
      "dry-run": { type: "boolean" },
      help: { type: "boolean", short: "h" }
    }
  });
  if (values.help)
    return console.log(USAGE);
  const unknown = values.engine?.find((name) => !NAMES.includes(name));
  if (unknown !== undefined)
    throw new UsageError("usage", `unknown engine: ${unknown}`);
  const file = findSiteFile(process.cwd());
  const site = readSite(file);
  const questions = siteQuestions(site, geoFacts(site));
  const chosen = values.engine;
  if (values["dry-run"]) {
    console.log(questions.map((q, i) => `${String(i + 1)}. ${q}`).join(`
`));
    console.log(estimateLines(chosen ?? NAMES, questions.length, process.env).join(`
`));
    console.log(`cap per engine: $${(spendCapMicroUsd(process.env) / 1e6).toFixed(2)}`);
    return;
  }
  const engines = chosen ?? enginesWithKey(process.env);
  if (engines.length === 0)
    throw new UsageError("missing_api_key", "no engine has a key set; see seo-ai-check --help");
  const out = join2(dirname2(file), "data", "ai-checks.ndjson");
  const stored = existsSync2(out) ? readFileSync2(out, "utf8").split(`
`).filter((line) => line !== "").map((line) => JSON.parse(line)) : [];
  await mkdir(dirname2(out), { recursive: true });
  for (const name of engines) {
    try {
      const run = await checkEngine(name, site, { env: process.env, stored });
      await appendFile(out, run.rows.map((row) => `${JSON.stringify(row)}
`).join(""));
      stored.push(...run.rows);
      console.log(`${name}: ${String(run.rows.length)} answered, ${String(run.alreadyStored)} already stored today, of ${String(run.questions)}; $${run.spentUsd.toFixed(4)}${run.stop === null ? "" : `; incomplete: ${run.stop}`}`);
      if (run.stop !== null)
        process.exitCode = 1;
    } catch (error) {
      if (!(error instanceof UsageError))
        throw error;
      console.error(`${name}: ${error.message}`);
      process.exitCode = 1;
    }
  }
  const summary = join2(dirname2(out), "ai-summary.json");
  await writeFile(summary, `${JSON.stringify(summarise(stored), null, 2)}
`);
}
main().catch((error) => {
  console.error(`seo-ai-check: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
