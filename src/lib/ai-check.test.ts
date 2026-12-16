import { afterEach, expect, test, vi } from "vitest";
import {
  checkEngine,
  enginesWithKey,
  estimateLines,
  spendCapMicroUsd,
  summarise,
  type AiCheck,
} from "./ai-check.ts";
import { ENGINES, type EngineName } from "./geo-engines.ts";
import { geoAnswer } from "./geo-fake.ts";
import type { Site } from "./site.ts";

const site: Site = {
  name: "Fakely Clean Services LLC",
  base_url: "https://fakely-clean.example.test/",
  locale: "en-US",
  market: { city: "Faketown", service: "office cleaning" },
  competitors: ["Fake Rival Cleaning"],
  questions: ["Fake question one?", "Fake question two?"],
};
const KEY = "fake-key-marker-0001";
const NOW = () => Date.parse("2026-12-01T10:00:00Z");
const names = Object.keys(ENGINES) as EngineName[];
const run = (engine: EngineName, stored: AiCheck[] = [], env = {}) =>
  checkEngine(engine, site, {
    env: { [ENGINES[engine].keyEnv]: KEY, ...env },
    stored,
    now: NOW,
    retryWaitsMs: [0],
  });

afterEach(() => vi.unstubAllGlobals());

test.each(names)(
  "%s: stores derived fields only, never the answer, a cited URL or the key",
  async (engine) => {
    vi.stubGlobal("fetch", async () =>
      geoAnswer(engine, "1. Fake Rival Cleaning\n2. Fakely Clean Services", [
        "https://fakely-clean.example.test/",
      ]),
    );
    const result = await run(engine);
    expect(result.stop).toBeNull();
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]).toEqual({
      engine,
      model: ENGINES[engine].defaultModel,
      checked_on: "2026-12-01",
      prompt: "Fake question one?",
      brand_mentioned: true,
      url_cited: true,
      position: 2,
      competitors_mentioned: ["Fake Rival Cleaning"],
      cost_usd: expect.any(Number),
    });
    expect(JSON.stringify(result)).not.toContain(KEY);
  },
);

test("a question already stored today is not paid for again", async () => {
  const fetch = vi.fn(async () => geoAnswer("openai", "Nobody", []));
  vi.stubGlobal("fetch", fetch);
  const first = await run("openai");
  const again = await run("openai", first.rows);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(again).toMatchObject({ rows: [], alreadyStored: 2, spentUsd: 0 });
});

test("a rejected key stops at once; a server error is retried and then counted", async () => {
  const refused = vi.fn(async () => new Response("{}", { status: 401 }));
  vi.stubGlobal("fetch", refused);
  expect((await run("claude")).stop).toBe("credentials_rejected");
  expect(refused).toHaveBeenCalledTimes(1);
  const down = vi.fn(async () => new Response("{}", { status: 500 }));
  vi.stubGlobal("fetch", down);
  expect((await run("claude")).stop).toBe("provider_error");
  expect(down).toHaveBeenCalledTimes(4);
});

test("no call is made that could pass the spend cap", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  expect((await run("openai", [], { GEO_MAX_USD_PER_RUN: "0.0001" })).stop).toBe(
    "spend_cap_reached",
  );
  expect(fetch).not.toHaveBeenCalled();
  for (const value of ["0", "11", "lots", "-1", "1e3"])
    expect(() => spendCapMicroUsd({ GEO_MAX_USD_PER_RUN: value })).toThrow();
});

test("only engines with a key run, and months are counted per engine", () => {
  expect(enginesWithKey({ GEO_GEMINI_API_KEY: "x", GEO_OPENAI_API_KEY: " " })).toEqual(["gemini"]);
  const row = (over: Partial<AiCheck>): AiCheck => ({
    engine: "openai",
    model: "m",
    checked_on: "2026-12-01",
    prompt: "q",
    brand_mentioned: false,
    url_cited: false,
    position: null,
    competitors_mentioned: [],
    cost_usd: 0,
    ...over,
  });
  expect(
    summarise([
      row({ brand_mentioned: true, position: 3, competitors_mentioned: ["A"] }),
      row({ competitors_mentioned: ["A"] }),
      row({ checked_on: "2026-11-30", url_cited: true }),
    ]),
  ).toEqual({
    "2026-12": {
      openai: {
        answers: 2,
        brand_mentioned: 1,
        url_cited: 0,
        positions: [3],
        competitors: { A: 2 },
      },
    },
    "2026-11": {
      openai: { answers: 1, brand_mentioned: 0, url_cited: 1, positions: [], competitors: {} },
    },
  });
});

test("the estimate needs no key and says which engines have none", () => {
  const lines = estimateLines(names, 10, { [ENGINES.claude.keyEnv]: KEY });
  expect(lines).toHaveLength(names.length);
  for (const line of lines) expect(line).toMatch(/^\w+: at most about \$\d+\.\d\d \(/);
  for (const name of names)
    expect(lines.find((line) => line.startsWith(`${name}:`))?.includes("no key set")).toBe(
      name !== "claude",
    );
  expect(lines.join()).not.toContain(KEY);
  expect(estimateLines(["gemini"], 1, {})).toHaveLength(1);
});
