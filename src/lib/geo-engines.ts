import { isRecord } from "./util.ts";

export type EngineName = "openai" | "gemini" | "claude" | "perplexity";

export interface ModelPrice {
  inputPerMTok: number;
  outputPerMTok: number;
  perSearch: number;
  longContext?: { aboveInputTokens: number; inputPerMTok: number; outputPerMTok: number };
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  searches: number;
}

export interface Parsed {
  text: string;
  citations: string[];
  usage: Usage | null;
  reportedUsd: number | null;
  finished: boolean;
}

export interface AskInput {
  question: string;
  model: string;
  key: string;
  version: string | null;
  city: string;
  country: string;
}

export interface EngineRequest {
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

export interface Engine {
  name: EngineName;
  keyEnv: string;
  modelEnv: string;
  defaultModel: string;
  versionEnv: string | null;
  defaultVersion: string | null;
  models: Readonly<Record<string, ModelPrice>>;
  assumedSearches: number;
  request(input: AskInput): EngineRequest;
  parse(json: unknown): Parsed;
  accountStop(status: number, json: unknown): string | null;
}

export const MAX_OUTPUT_TOKENS = 2_048;
export const MAX_SEARCHES = 3;
export const ASSUMED_INPUT_TOKENS = 60_000;
export const MAX_CALL_MICRO_USD = 1_000_000;

const MAX_TOKENS = 10_000_000;
const MAX_ITEMS = 500;
const MAX_CITATIONS_SCANNED = 2_000;

export class Malformed extends Error {
  constructor() {
    super("malformed engine answer");
    this.name = "Malformed";
  }
}

const count = (value: unknown, max = MAX_TOKENS): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= max
    ? value
    : null;

const list = (value: unknown): unknown[] => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Malformed();
  return value.slice(0, MAX_ITEMS);
};

const records = (value: unknown): Record<string, unknown>[] => list(value).filter(isRecord);

const usageOf = (input: unknown, output: unknown, searches: number): Usage | null => {
  const inputTokens = count(input);
  const outputTokens = count(output);
  return inputTokens === null || outputTokens === null
    ? null
    : { inputTokens, outputTokens, searches: Math.min(searches, 1_000) };
};

const sum = (...values: unknown[]): number | null => {
  let total = 0;
  for (const value of values) {
    if (value === undefined || value === null) continue;
    const n = count(value);
    if (n === null) return null;
    total += n;
  }
  return total;
};

function errorOf(json: unknown): { type: string; code: string; status: string; reasons: string[] } {
  const error = isRecord(json) && isRecord(json.error) ? json.error : {};
  const text = (value: unknown) => (typeof value === "string" ? value.slice(0, 200) : "");
  const reasons = records(Array.isArray(error.details) ? error.details : [])
    .map((detail) => text(detail.reason))
    .filter((reason) => reason !== "");
  return { type: text(error.type), code: text(error.code), status: text(error.status), reasons };
}

function commonStop(status: number): string | null {
  if (status === 401) return "credentials_rejected";
  if (status === 402) return "billing_error";
  if (status === 403) return "access_denied";
  if (status === 404) return "model_not_found";
  if (status >= 400 && status < 500 && status !== 408 && status !== 409 && status !== 429)
    return "request_refused";
  return null;
}

const textCitations = (annotations: unknown, into: string[]) => {
  for (const note of records(annotations)) {
    if (into.length >= MAX_CITATIONS_SCANNED) return;
    if (note.type === "url_citation" && typeof note.url === "string") into.push(note.url);
  }
};

const openai: Engine = {
  name: "openai",
  keyEnv: "GEO_OPENAI_API_KEY",
  modelEnv: "GEO_OPENAI_MODEL",
  defaultModel: "gpt-6-luna",
  versionEnv: null,
  defaultVersion: null,
  models: {
    "gpt-6-luna": { inputPerMTok: 0.1, outputPerMTok: 0.5, perSearch: 0.01 },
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
      store: false,
    },
  }),
  parse(json) {
    if (!isRecord(json) || !Array.isArray(json.output)) throw new Malformed();
    let text = "";
    let searches = 0;
    const citations: string[] = [];
    for (const item of records(json.output)) {
      if (item.type === "web_search_call") searches += 1;
      if (item.type !== "message") continue;
      for (const part of records(item.content)) {
        if (part.type !== "output_text") continue;
        if (typeof part.text !== "string") throw new Malformed();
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
      finished: json.status === "completed" || json.status === "incomplete",
    };
  },
  accountStop(status, json) {
    const { type, code } = errorOf(json);
    if (status === 429 && (type === "insufficient_quota" || code === "insufficient_quota"))
      return "quota_exhausted";
    if (code === "credit_balance_exhausted") return "quota_exhausted";
    return commonStop(status);
  },
};

const GEMINI_REDIRECT_HOST = "vertexaisearch.cloud.google.com";
const BARE_DOMAIN = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

const gemini: Engine = {
  name: "gemini",
  keyEnv: "GEO_GEMINI_API_KEY",
  modelEnv: "GEO_GEMINI_MODEL",
  defaultModel: "gemini-3.5-flash-lite",
  versionEnv: null,
  defaultVersion: null,
  models: {
    "gemini-3.5-flash-lite": { inputPerMTok: 0.3, outputPerMTok: 2.5, perSearch: 0.014 },
  },
  assumedSearches: 5,
  request: ({ question, model, key }) => ({
    url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    headers: { "x-goog-api-key": key },
    body: {
      contents: [{ role: "user", parts: [{ text: question }] }],
      tools: [{ google_search: {} }],
      generationConfig: { maxOutputTokens: MAX_OUTPUT_TOKENS },
    },
  }),
  parse(json) {
    if (!isRecord(json)) throw new Malformed();
    const candidates = list(json.candidates);
    const usage = isRecord(json.usageMetadata) ? json.usageMetadata : {};
    const candidate = candidates[0];
    if (candidate === undefined) {
      if (isRecord(json.promptFeedback) && typeof json.promptFeedback.blockReason === "string")
        return { text: "", citations: [], usage: null, reportedUsd: null, finished: true };
      throw new Malformed();
    }
    if (!isRecord(candidate)) throw new Malformed();
    let text = "";
    const content = isRecord(candidate.content) ? candidate.content : {};
    for (const part of records(content.parts)) {
      if (part.thought === true || part.text === undefined) continue;
      if (typeof part.text !== "string") throw new Malformed();
      text += part.text;
    }
    const grounding = isRecord(candidate.groundingMetadata) ? candidate.groundingMetadata : {};
    const citations: string[] = [];
    for (const chunk of records(grounding.groundingChunks)) {
      if (citations.length >= MAX_CITATIONS_SCANNED) break;
      const web = isRecord(chunk.web) ? chunk.web : {};
      if (typeof web.uri !== "string") continue;
      const host = URL.parse(web.uri)?.hostname;
      if (host !== GEMINI_REDIRECT_HOST) citations.push(web.uri);
      else if (typeof web.title === "string" && BARE_DOMAIN.test(web.title))
        citations.push(`https://${web.title}/`);
    }
    return {
      text,
      citations,
      usage: usageOf(
        sum(usage.promptTokenCount, usage.toolUsePromptTokenCount),
        sum(usage.candidatesTokenCount, usage.thoughtsTokenCount),
        list(grounding.webSearchQueries).length,
      ),
      reportedUsd: null,
      finished: true,
    };
  },
  accountStop(status, json) {
    const { reasons, status: state } = errorOf(json);
    if (reasons.includes("API_KEY_INVALID") || reasons.includes("API_KEY_EXPIRED"))
      return "credentials_rejected";
    if (status === 429 && state === "RESOURCE_EXHAUSTED" && reasons.includes("BILLING_DISABLED"))
      return "billing_error";
    return commonStop(status);
  },
};

const claude: Engine = {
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
      longContext: { aboveInputTokens: 100_000, inputPerMTok: 0.5, outputPerMTok: 2.5 },
    },
    "claude-sonnet-5-5": { inputPerMTok: 2, outputPerMTok: 10, perSearch: 0.01 },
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
          user_location: { type: "approximate", city, country },
        },
      ],
    },
  }),
  parse(json) {
    if (!isRecord(json) || !Array.isArray(json.content)) throw new Malformed();
    const blocks = records(json.content);
    const lastResult = blocks.findLastIndex((block) => block.type === "web_search_tool_result");
    let text = "";
    const citations: string[] = [];
    for (const block of blocks.slice(lastResult + 1)) {
      if (block.type !== "text") continue;
      if (typeof block.text !== "string") throw new Malformed();
      text += block.text;
      for (const cite of records(block.citations)) {
        if (citations.length >= MAX_CITATIONS_SCANNED) break;
        if (cite.type === "web_search_result_location" && typeof cite.url === "string")
          citations.push(cite.url);
      }
    }
    const usage = isRecord(json.usage) ? json.usage : {};
    const tools = isRecord(usage.server_tool_use) ? usage.server_tool_use : {};
    return {
      text,
      citations,
      usage: usageOf(
        sum(usage.input_tokens, usage.cache_creation_input_tokens, usage.cache_read_input_tokens),
        usage.output_tokens,
        count(tools.web_search_requests, 1_000) ?? 0,
      ),
      reportedUsd: null,
      finished: json.stop_reason === "end_turn" || json.stop_reason === "max_tokens",
    };
  },
  accountStop: (status) => commonStop(status),
};

const perplexity: Engine = {
  name: "perplexity",
  keyEnv: "GEO_PERPLEXITY_API_KEY",
  modelEnv: "GEO_PERPLEXITY_MODEL",
  defaultModel: "perplexity/sonar",
  versionEnv: null,
  defaultVersion: null,
  models: {
    "perplexity/sonar": { inputPerMTok: 0.25, outputPerMTok: 2.5, perSearch: 0.0025 },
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
      max_steps: MAX_SEARCHES,
    },
  }),
  parse(json) {
    if (!isRecord(json) || !Array.isArray(json.output)) throw new Malformed();
    let text = "";
    let resultSearches = 0;
    const citations: string[] = [];
    const sources: string[] = [];
    for (const item of records(json.output)) {
      if (item.type === "search_results") {
        resultSearches += 1;
        for (const result of records(item.results)) {
          if (sources.length >= MAX_CITATIONS_SCANNED) break;
          if (typeof result.url === "string") sources.push(result.url);
        }
      }
      if (item.type !== "message") continue;
      for (const part of records(item.content)) {
        if (part.type !== "output_text") continue;
        if (typeof part.text !== "string") throw new Malformed();
        text += part.text;
        textCitations(part.annotations, citations);
      }
    }
    const usage = isRecord(json.usage) ? json.usage : {};
    const details = isRecord(usage.tool_calls_details) ? usage.tool_calls_details : {};
    const invoked = (name: string) =>
      isRecord(details[name]) ? (count(details[name].invocation, 1_000) ?? 0) : 0;
    const cost = isRecord(usage.cost) ? usage.cost.total_cost : undefined;
    return {
      text,
      citations: [...citations, ...sources],
      usage: usageOf(
        usage.input_tokens,
        usage.output_tokens,
        Math.max(invoked("search_web") + invoked("web_search"), resultSearches),
      ),
      reportedUsd:
        typeof cost === "number" && Number.isFinite(cost) && cost >= 0 && cost <= 1_000
          ? cost
          : null,
      finished: json.status === "completed" || json.status === "incomplete",
    };
  },
  accountStop: (status) => commonStop(status),
};

export const ENGINES: Readonly<Record<EngineName, Engine>> = { openai, gemini, claude, perplexity };

export function callMicroUsd(price: ModelPrice, usage: Usage, reportedUsd: number | null): number {
  const tier =
    price.longContext !== undefined && usage.inputTokens > price.longContext.aboveInputTokens
      ? price.longContext
      : price;
  const usd =
    (usage.inputTokens * tier.inputPerMTok) / 1_000_000 +
    (usage.outputTokens * tier.outputPerMTok) / 1_000_000 +
    usage.searches * price.perSearch;
  const reported = reportedUsd === null ? 0 : reportedUsd;
  return Math.min(MAX_CALL_MICRO_USD, Math.round(Math.max(usd, reported) * 1_000_000));
}

export const estimateMicroUsd = (engine: Engine, price: ModelPrice): number =>
  callMicroUsd(
    price,
    {
      inputTokens: ASSUMED_INPUT_TOKENS,
      outputTokens: MAX_OUTPUT_TOKENS,
      searches: engine.assumedSearches,
    },
    null,
  );
