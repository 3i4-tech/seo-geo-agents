import { setTimeout as delay } from "node:timers/promises";
import { analyse, cleanAnswer, geoFacts, MAX_RESPONSE_BYTES, siteQuestions } from "./geo.ts";
import {
  callMicroUsd,
  ENGINES,
  estimateMicroUsd,
  Malformed,
  type Engine,
  type EngineName,
  type ModelPrice,
  type Parsed,
} from "./geo-engines.ts";
import { readCapped } from "./http-get.ts";
import type { Site } from "./site.ts";
import { UsageError } from "./util.ts";

type Env = Readonly<Record<string, string | undefined>>;

// Derived fields only: the answer's text and its cited URLs are untrusted and never kept.
export interface AiCheck {
  engine: EngineName;
  model: string;
  checked_on: string;
  prompt: string;
  brand_mentioned: boolean;
  url_cited: boolean;
  position: number | null;
  competitors_mentioned: string[];
  cost_usd: number;
}

export interface EngineRun {
  rows: AiCheck[];
  spentUsd: number;
  questions: number;
  alreadyStored: number;
  stop: string | null;
}

export interface AiCheckOptions {
  env: Env;
  stored: readonly AiCheck[];
  now?: () => number;
  retryWaitsMs?: readonly number[];
  requestTimeoutMs?: number;
}

const MODEL = /^[a-z0-9][a-z0-9._/-]{0,79}$/;
const API_VERSION = /^\d{4}-\d{2}-\d{2}$/;
const MAX_FAILURES_IN_A_ROW = 3;

export function spendCapMicroUsd(env: Env): number {
  const text = env.GEO_MAX_USD_PER_RUN?.trim() ?? "";
  if (text === "") return 1_000_000;
  const usd = /^\d{1,2}(\.\d{1,6})?$/.test(text) ? Number(text) : Number.NaN;
  if (!(usd > 0 && usd <= 10))
    throw new UsageError(
      "invalid_spend_cap",
      "GEO_MAX_USD_PER_RUN must be a USD amount above 0 and at most 10",
    );
  return Math.round(usd * 1_000_000);
}

export const enginesWithKey = (env: Env): EngineName[] =>
  (Object.keys(ENGINES) as EngineName[]).filter(
    (name) => (env[ENGINES[name].keyEnv]?.trim() ?? "") !== "",
  );

function pricedModel(engine: Engine, env: Env): { model: string; price: ModelPrice } {
  const model = env[engine.modelEnv]?.trim() || engine.defaultModel;
  if (!MODEL.test(model))
    throw new UsageError("invalid_model", `${engine.modelEnv} is not a model id`);
  const price: ModelPrice | undefined = Object.hasOwn(engine.models, model)
    ? engine.models[model]
    : undefined;
  if (price === undefined)
    throw new UsageError("unpriced_model", `${engine.modelEnv} names a model with no price`);
  return { model, price };
}

/** What a run of `count` questions may cost, one line per engine. Needs no key and calls nothing. */
export function estimateLines(names: readonly EngineName[], count: number, env: Env): string[] {
  const withKey = new Set(enginesWithKey(env));
  return names.map((name) => {
    const engine = ENGINES[name];
    const { model, price } = pricedModel(engine, env);
    const most = (estimateMicroUsd(engine, price) * count) / 1_000_000;
    const key = withKey.has(name) ? "" : `; no key set (${engine.keyEnv}), so it would not run`;
    return `${name}: at most about $${most.toFixed(2)} (${model})${key}`;
  });
}

function setup(engine: Engine, env: Env) {
  const key = env[engine.keyEnv]?.trim() ?? "";
  if (key === "") throw new UsageError("missing_api_key", `${engine.keyEnv} is unset`);
  if (/[\p{Cc}\s]/u.test(key))
    throw new UsageError("invalid_api_key", `${engine.keyEnv} is not a single token`);
  const { model, price } = pricedModel(engine, env);
  let version: string | null = null;
  if (engine.versionEnv !== null) {
    version = env[engine.versionEnv]?.trim() || engine.defaultVersion;
    if (version === null || !API_VERSION.test(version))
      throw new UsageError("invalid_api_version", `${engine.versionEnv} is not a date`);
  }
  return { key, model, price, version };
}

type Asked =
  | { kind: "answer"; row: AiCheck }
  | { kind: "failed"; code: string; transient: boolean }
  | { kind: "stop"; code: string };

export async function checkEngine(
  name: EngineName,
  site: Site,
  options: AiCheckOptions,
): Promise<EngineRun> {
  const engine = ENGINES[name];
  const cap = spendCapMicroUsd(options.env);
  const { key, model, price, version } = setup(engine, options.env);
  const facts = geoFacts(site);
  const questions = siteQuestions(site, facts);
  const checkedOn = new Date((options.now ?? Date.now)()).toISOString().slice(0, 10);
  const done = new Set(
    options.stored
      .filter((row) => row.engine === name && row.checked_on === checkedOn)
      .map((row) => row.prompt),
  );
  const todo = questions.filter((question) => !done.has(question));
  const waits = options.retryWaitsMs ?? [5_000, 20_000];
  const estimate = estimateMicroUsd(engine, price);
  const rows: AiCheck[] = [];
  let spent = 0;

  // A call whose cost is unknown is charged at the estimate, so the cap is never passed unseen.
  const once = async (question: string): Promise<Asked> => {
    const { url, headers, body } = engine.request({
      question,
      model,
      key,
      version,
      city: facts.city,
      country: facts.country,
    });
    let status: number;
    let text: string;
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { ...headers, accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(options.requestTimeoutMs ?? 120_000),
      });
      status = response.status;
      const read =
        response.body === null
          ? { body: Buffer.alloc(0), tooLarge: false }
          : await readCapped(response.body, MAX_RESPONSE_BYTES);
      if (read.tooLarge) {
        spent += estimate;
        return { kind: "failed", code: "response_too_large", transient: false };
      }
      text = read.body.toString("utf8");
    } catch {
      spent += estimate;
      return { kind: "failed", code: "request_failed", transient: true };
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    if (status < 200 || status >= 300) {
      const stop = engine.accountStop(status, json);
      if (stop !== null) return { kind: "stop", code: stop };
      if (status === 429) return { kind: "failed", code: "rate_limited", transient: true };
      if (status >= 500) return { kind: "failed", code: "provider_error", transient: true };
      return { kind: "stop", code: "request_refused" };
    }
    let parsed: Parsed;
    try {
      parsed = engine.parse(json);
    } catch (error) {
      if (!(error instanceof Malformed)) throw error;
      spent += estimate;
      return { kind: "failed", code: "malformed_response", transient: false };
    }
    const micros =
      parsed.usage === null ? estimate : callMicroUsd(price, parsed.usage, parsed.reportedUsd);
    spent += micros;
    if (!parsed.finished) return { kind: "failed", code: "answer_incomplete", transient: false };
    const answer = cleanAnswer(parsed.text);
    if (answer.trim() === "") return { kind: "failed", code: "empty_answer", transient: false };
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
        cost_usd: micros / 1_000_000,
      },
    };
  };

  const ask = async (question: string): Promise<Asked> => {
    for (let attempt = 0; ; attempt += 1) {
      const result = await once(question);
      const wait = waits[attempt];
      if (result.kind !== "failed" || !result.transient || wait === undefined) return result;
      if (spent + estimate > cap) return { kind: "stop", code: "spend_cap_reached" };
      await delay(wait);
    }
  };

  let stop: string | null = null;
  let issue: string | null = null;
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
    spentUsd: spent / 1_000_000,
    questions: questions.length,
    alreadyStored: questions.length - todo.length,
    stop: stop ?? issue,
  };
}

export interface EngineMonth {
  answers: number;
  brand_mentioned: number;
  url_cited: number;
  positions: number[];
  competitors: Record<string, number>;
}

// Counted here so that no agent has to count rows.
export function summarise(
  rows: readonly AiCheck[],
): Record<string, Partial<Record<EngineName, EngineMonth>>> {
  const months: Record<string, Partial<Record<EngineName, EngineMonth>>> = {};
  for (const row of rows) {
    const month = (months[row.checked_on.slice(0, 7)] ??= {});
    const engine = (month[row.engine] ??= {
      answers: 0,
      brand_mentioned: 0,
      url_cited: 0,
      positions: [],
      competitors: {},
    });
    engine.answers += 1;
    if (row.brand_mentioned) engine.brand_mentioned += 1;
    if (row.url_cited) engine.url_cited += 1;
    if (row.position !== null) engine.positions.push(row.position);
    for (const name of row.competitors_mentioned)
      engine.competitors[name] = (engine.competitors[name] ?? 0) + 1;
  }
  return months;
}
