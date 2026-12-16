import { randomUUID } from "node:crypto";
import type { EngineName } from "./geo-engines.ts";

export const FAKE_USAGE = { input: 1_000, output: 200, searches: 1 };

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const title = (url: string) => URL.parse(url)?.hostname ?? "Fake source";

export function geoAnswer(
  engine: EngineName,
  text: string,
  citations: readonly string[],
  usage = FAKE_USAGE,
): Response {
  if (engine === "openai")
    return json(200, {
      id: `resp_${randomUUID()}`,
      object: "response",
      status: "completed",
      output: [
        ...Array.from({ length: usage.searches }, () => ({
          type: "web_search_call",
          id: `ws_${randomUUID()}`,
          status: "completed",
          action: { type: "search", query: "fake query" },
        })),
        {
          type: "message",
          id: `msg_${randomUUID()}`,
          status: "completed",
          role: "assistant",
          content: [
            {
              type: "output_text",
              text,
              annotations: citations.map((url) => ({
                type: "url_citation",
                url,
                title: title(url),
                start_index: 0,
                end_index: 1,
              })),
            },
          ],
        },
      ],
      usage: {
        input_tokens: usage.input,
        output_tokens: usage.output,
        total_tokens: usage.input + usage.output,
      },
    });
  if (engine === "gemini")
    return json(200, {
      candidates: [
        {
          content: { role: "model", parts: [{ text }] },
          finishReason: "STOP",
          groundingMetadata: {
            webSearchQueries: Array.from({ length: usage.searches }, () => "fake query"),
            groundingChunks: citations.map((url) => ({
              web: {
                uri: `https://vertexaisearch.cloud.google.com/grounding-api-redirect/${randomUUID()}`,
                title: title(url),
              },
            })),
          },
        },
      ],
      usageMetadata: {
        promptTokenCount: usage.input,
        candidatesTokenCount: usage.output,
        totalTokenCount: usage.input + usage.output,
      },
    });
  if (engine === "claude")
    return json(200, {
      id: `msg_${randomUUID()}`,
      type: "message",
      role: "assistant",
      model: "claude-haiku-5-5",
      content: [
        { type: "text", text: "I'll search for that." },
        {
          type: "server_tool_use",
          id: "srvtoolu_fake",
          name: "web_search",
          input: { query: "fake query" },
        },
        {
          type: "web_search_tool_result",
          tool_use_id: "srvtoolu_fake",
          content: citations.map((url) => ({
            type: "web_search_result",
            url,
            title: title(url),
            encrypted_content: "fake",
            page_age: null,
          })),
        },
        {
          type: "text",
          text,
          citations: citations.map((url) => ({
            type: "web_search_result_location",
            url,
            title: title(url),
            encrypted_index: "fake",
            cited_text: "fake cited text",
          })),
        },
      ],
      stop_reason: "end_turn",
      usage: {
        input_tokens: usage.input,
        output_tokens: usage.output,
        server_tool_use: { web_search_requests: usage.searches },
      },
    });
  return json(200, {
    id: randomUUID(),
    object: "response",
    created_at: 1_800_000_000,
    status: "completed",
    model: "perplexity/sonar",
    output: [
      {
        type: "search_results",
        queries: ["fake query"],
        results: citations.map((url, index) => ({
          id: index + 1,
          url,
          title: title(url),
          snippet: "",
          source: "web",
        })),
      },
      {
        type: "message",
        id: randomUUID(),
        status: "completed",
        role: "assistant",
        content: [{ type: "output_text", text, annotations: [] }],
      },
    ],
    usage: {
      input_tokens: usage.input,
      output_tokens: usage.output,
      total_tokens: usage.input + usage.output,
      tool_calls_details: { search_web: { invocation: usage.searches } },
      cost: { currency: "USD", input_cost: 0, output_cost: 0, total_cost: 0.004 },
    },
  });
}
