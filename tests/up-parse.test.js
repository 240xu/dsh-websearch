// tests/parse.test.js — unit tests for the pure parse functions of each backend.
// Run: node --test tests/parse.test.js
import { test } from "node:test";
import assert from "node:assert/strict";

import { parseParallelResult, parallelParseLimit } from "../lib/backends/parallel.js";
import { parseExaResult } from "../lib/backends/exa.js";
import { parseDdgHtml } from "../lib/backends/ddg.js";
import { parseOpenAIResponses } from "../lib/backends/openai.js";
import { mapAnthropicResponse } from "../lib/backends/anthropic-like.js";

test("parseParallelResult: JSON-string text → sources", () => {
  const inner = JSON.stringify({
    search_id: "s1",
    results: [
      { url: "https://a.com", title: "A", publish_date: null, excerpts: ["snippet A"] },
      { url: "https://b.com", title: "B", publish_date: "2024-01-01", excerpts: [] },
    ],
  });
  const result = { content: [{ text: inner }] };
  const got = parseParallelResult(result, 8);
  assert.equal(got.length, 2);
  assert.equal(got[0].url, "https://a.com");
  assert.equal(got[0].snippet, "snippet A");
  assert.equal(got[0].title, "A");
  assert.equal(got[1].publishedAt, "2024-01-01");
  assert.equal(got[1].snippet, undefined);
});

test("parseParallelResult: empty/non-JSON → []", () => {
  assert.deepEqual(parseParallelResult({}, 8), []);
  assert.deepEqual(parseParallelResult({ content: [] }, 8), []);
  assert.deepEqual(parseParallelResult({ content: [{ text: "not-json" }] }, 8), []);
});

test("parseParallelResult: caps at maxResults", () => {
  const inner = JSON.stringify({
    results: Array.from({ length: 20 }, (_, i) => ({
      url: `https://x${i}.com`,
      title: "x",
      excerpts: [],
    })),
  });
  const got = parseParallelResult({ content: [{ text: inner }] }, 5);
  assert.equal(got.length, 5);
});

test("parseExaResult: human-readable text blocks → sources", () => {
  const block1 = [
    "Title: Node.js 24",
    "URL: https://nodejs.org",
    "Published: 2025-04-22",
    "Author: Node",
    "Highlights:",
    "  - Faster startup",
    "  - New fetch",
  ].join("\n");
  const block2 = [
    "Title: Deno 2",
    "URL: https://deno.com",
    "Highlights:",
    "  - One thing",
  ].join("\n");
  const text = block1 + "\n\n---\n\n" + block2;
  const got = parseExaResult({ content: [{ text }] }, 8);
  assert.equal(got.length, 2);
  assert.equal(got[0].url, "https://nodejs.org");
  assert.equal(got[0].title, "Node.js 24");
  assert.equal(got[0].publishedAt, "2025-04-22");
  assert.equal(got[0].snippet, "Faster startup", "official Exa uses the first highlight");
  assert.equal(got[1].url, "https://deno.com");
  assert.equal(got[1].snippet, "One thing");
});

test("parseExaResult: first useful passage, bounded by field and result", () => {
  const samples = [
    ["\n# Guide\n[Home](/) | [Next](/next)\n\n第一句\n第二句\n\n  - unrelated", "第一句\n第二句"],
    [" plain paragraph\n- footer", "plain paragraph"],
    ["\n- unindented\n- second", "unindented"],
    ["\n  * **valid** description\n  * next", "**valid** description"],
    ["\nGuide\n\nText: fallback\nsecond line", "fallback\nsecond line"],
    ["\n[Next](https://example.org)\nAuthor: Example", undefined],
    ["\n\n", undefined],
    ["\n" + "文".repeat(900), "文".repeat(800)],
  ];
  const content = samples.map(([body], i) => ({
    text: `Title: Guide\r\nURL: https://example.org/${i}\r\nHighlights:${body}`,
  }));
  const sources = parseExaResult({ content }, 8);
  assert.deepEqual(sources.map(s => s.snippet), samples.map(([, expected]) => expected));
  const joined = content.slice(6).map(c => c.text).join("\r\n\r\n---\r\n\r\n");
  assert.deepEqual(parseExaResult({ content: joined }, 8), sources.slice(6));
});

test("parseExaResult: skips plain navigation and standalone headings before prose", () => {
  const content = "Title: Guide\nURL: https://example.org/chapter\nHighlights:\nHome | Docs | Next\n\n## Overview\n\nActual body.\n\n- Related items";
  assert.equal(parseExaResult({ content }, 1)[0].snippet, "Actual body.");
});

test("parseExaResult: accepts the Text single-block form", () => {
  const got = parseExaResult({ content: [{ text: "Title: A\nURL: https://a.example\nText: one paragraph" }] }, 8);
  assert.equal(got.length, 1);
  assert.equal(got[0].snippet, "one paragraph");
  const multiline = parseExaResult({ content: [{ text: "Title: A\nURL: https://a.example\nText: line one\nline two" }] }, 8);
  assert.equal(multiline[0].snippet, "line one\nline two");
});

test("parseExaResult: skips blocks without URL", () => {
  const text = "Title: bad\n\n---\n\nURL: https://ok.com\nTitle: OK";
  const got = parseExaResult({ content: [{ text }] }, 8);
  assert.equal(got.length, 1);
  assert.equal(got[0].url, "https://ok.com");
});

test("parseDdgHtml: extracts uddg-decoded urls, titles, snippets", () => {
  const enc = encodeURIComponent("https://example.com/post");
  const html = [
    '<div class="result">',
    `  <a class="result__a" href="//duckduckgo.com/l/?uddg=${enc}&rut=abc">Example <b>Post</b></a>`,
    `  <a class="result__snippet" href="x">This is a snippet about it</a>`,
    "</div>",
  ].join("\n");
  const got = parseDdgHtml(html, 8);
  assert.equal(got.length, 1);
  assert.equal(got[0].url, "https://example.com/post");
  assert.equal(got[0].title, "Example Post");
  assert.equal(got[0].snippet, "This is a snippet about it");
});

test("parseDdgHtml: empty body → []", () => {
  assert.deepEqual(parseDdgHtml("", 8), []);
});

test("mapAnthropicResponse: result blocks + citation snippets", () => {
  const response = {
    content: [
      {
        type: "web_search_tool_result",
        content: [
          { type: "web_search_result", url: "https://a.com", title: "A", page_age: "2024-01-01" },
          { type: "web_search_result", url: "https://b.com", title: "B" },
        ],
      },
      {
        type: "text",
        text: "Some answer",
        citations: [{ url: "https://a.com", cited_text: "quoted A text" }],
      },
    ],
  };
  const got = mapAnthropicResponse(response, "deepseek");
  assert.equal(got.sources.length, 2);
  assert.equal(got.sources[0].snippet, "quoted A text");
  assert.equal(got.sources[0].publishedAt, "2024-01-01");
  assert.equal(got.sources[1].snippet, undefined);
});

test("mapAnthropicResponse: throws when no result block", () => {
  assert.throws(
    () => mapAnthropicResponse({ content: [{ type: "text", text: "x" }] }, "deepseek"),
    /no web_search_tool_result blocks/,
  );
});

test("mapAnthropicResponse: dedupes by url", () => {
  const response = {
    content: [
      {
        type: "web_search_tool_result",
        content: [
          { type: "web_search_result", url: "https://a.com", title: "A1" },
          { type: "web_search_result", url: "https://a.com", title: "A2" },
          { type: "web_search_result", url: "https://b.com", title: "B" },
        ],
      },
    ],
  };
  const got = mapAnthropicResponse(response);
  assert.equal(got.sources.length, 2);
});

test("parseOpenAIResponses: url_citation annotations → sources", () => {
  const json = {
    output: [
      {
        type: "message",
        content: [
          {
            type: "output_text",
            text: "Answer with link",
            annotations: [
              { type: "url_citation", url: "https://a.com", title: "A", start_index: 0, end_index: 6 },
              { type: "url_citation", url: "https://b.com", title: "B", start_index: 7, end_index: 9 },
            ],
          },
        ],
      },
    ],
  };
  const got = parseOpenAIResponses(json, 8);
  assert.equal(got.length, 2);
  assert.equal(got[0].snippet, "Answer");
  assert.equal(got[1].snippet, "wi");
  assert.equal(got[0].title, "A");
});

test("parseOpenAIResponses: dedupes by url, caps maxResults", () => {
  const json = {
    output: [
      {
        type: "message",
        content: [
          {
            type: "output_text",
            text: "x",
            annotations: Array.from({ length: 10 }, (_, i) => ({
              type: "url_citation",
              url: `https://u${i}.com`,
              title: "t" + i,
            })),
          },
        ],
      },
    ],
  };
  const got = parseOpenAIResponses(json, 3);
  assert.equal(got.length, 3);
});


// ===== NEW BACKEND TESTS (v2.0) =====

import { parseBraveResult } from "../lib/backends/brave.js";
import { parseTavilyResult } from "../lib/backends/tavily.js";
import { parseSerperResult } from "../lib/backends/serper.js";
import { parseSearxngResult } from "../lib/backends/searxng.js";
import { parseMojeekResult } from "../lib/backends/mojeek.js";

test("parseBraveResult: human-readable blocks → sources", () => {
  const data = {
    web: {
      results: [
        { url: "https://nodejs.org", title: "Node.js 24", description: "Faster startup", age: "2025-04-22" },
        { url: "https://deno.com", title: "Deno 2", description: "One thing" },
        { title: "No URL" }, // should be skipped
      ],
    },
  };
  const got = parseBraveResult(data, 8);
  assert.equal(got.length, 2);
  assert.equal(got[0].url, "https://nodejs.org");
  assert.equal(got[0].title, "Node.js 24");
  assert.equal(got[0].snippet, "Faster startup");
  assert.equal(got[0].publishedAt, "2025-04-22");
  assert.equal(got[1].url, "https://deno.com");
  assert.equal(got[1].snippet, "One thing");
});

test("parseBraveResult: empty/non-object → []", () => {
  assert.deepEqual(parseBraveResult({}, 8), []);
  assert.deepEqual(parseBraveResult({ web: {} }, 8), []);
  assert.deepEqual(parseBraveResult({ web: { results: [] } }, 8), []);
});

test("parseBraveResult: caps at maxResults", () => {
  const data = {
    web: {
      results: Array.from({ length: 20 }, (_, i) => ({
        url: `https://x${i}.com`,
        title: "x",
        description: "desc",
      })),
    },
  };
  const got = parseBraveResult(data, 5);
  assert.equal(got.length, 5);
});

test("parseTavilyResult: results + answer → sources", () => {
  const data = {
    answer: "AI generated summary",
    results: [
      { url: "https://a.com", title: "A", content: "content A", score: 0.9 },
      { url: "https://b.com", title: "B", content: "content B", score: 0.8 },
    ],
  };
  const got = parseTavilyResult(data, 8);
  // answer now surfaces as result.content per the seam contract, not a fake source
  assert.equal(got.sources.length, 2);
  assert.equal(got.content, "AI generated summary");
  assert.equal(got.sources[0].url, "https://a.com");
  assert.equal(got.sources[0].title, "A");
  assert.equal(got.sources[0].snippet, "content A");
  assert.equal(got.sources[1].url, "https://b.com");
});

test("parseTavilyResult: without answer", () => {
  const data = {
    results: [{ url: "https://a.com", title: "A", content: "content A" }],
  };
  const got = parseTavilyResult(data, 8);
  assert.equal(got.sources.length, 1);
  assert.equal(got.content, undefined);
  assert.equal(got.sources[0].url, "https://a.com");
});

test("parseTavilyResult: caps at maxResults", () => {
  const data = {
    answer: "answer",
    results: Array.from({ length: 20 }, (_, i) => ({
      url: `https://x${i}.com`,
      title: "x",
      content: "desc",
    })),
  };
  const got = parseTavilyResult(data, 5);
  // maxResults bounds sources only; the answer rides in content, not counted
  assert.equal(got.sources.length, 5);
  assert.equal(got.content, "answer");
});

test("parseTavilyResult: empty → []", () => {
  assert.deepEqual(parseTavilyResult({}, 8).sources, []);
  assert.deepEqual(parseTavilyResult({ results: [] }, 8).sources, []);
});

test("parseSerperResult: organic results → sources", () => {
  const data = {
    organic: [
      { link: "https://a.com", title: "A", snippet: "snippet A", position: 1 },
      { link: "https://b.com", title: "B", snippet: "snippet B", position: 2 },
      { link: "https://c.com", title: "C" }, // no snippet
    ],
    news: [
      { link: "https://news.com", title: "News", snippet: "news snippet", date: "2024-01-01" },
    ],
  };
  const got = parseSerperResult(data, 8);
  assert.equal(got.length, 4);
  assert.equal(got[0].url, "https://a.com");
  assert.equal(got[0].snippet, "snippet A");
  assert.equal(got[3].url, "https://news.com");
  assert.equal(got[3].publishedAt, "2024-01-01");
});

test("parseSerperResult: empty → []", () => {
  assert.deepEqual(parseSerperResult({}, 8), []);
  assert.deepEqual(parseSerperResult({ organic: [] }, 8), []);
});

test("parseSerperResult: caps at maxResults", () => {
  const data = {
    organic: Array.from({ length: 20 }, (_, i) => ({
      link: `https://x${i}.com`,
      title: "x",
      snippet: "desc",
    })),
  };
  const got = parseSerperResult(data, 5);
  assert.equal(got.length, 5);
});

test("parseSearxngResult: results → sources", () => {
  const data = {
    results: [
      { url: "https://a.com", title: "A", content: "content A", engine: "google" },
      { url: "https://b.com", title: "B", content: "content B", engine: "bing" },
      { title: "No URL" }, // skipped
    ],
  };
  const got = parseSearxngResult(data, 8);
  assert.equal(got.length, 2);
  assert.equal(got[0].url, "https://a.com");
  assert.equal(got[0].title, "A");
  assert.equal(got[0].snippet, "content A");
  assert.equal(got[0].sourceEngine, "google");
});

test("parseSearxngResult: wrong field types are skipped instead of throwing", () => {
  const data = { results: [
    { url: "https://ok.example/1", title: "ok", content: "snippet" },
    { url: "https://ok.example/2", content: 42 },
    { url: 7, title: "bad url type" },
    { url: "javascript:alert(1)" },
  ] };
  const got = parseSearxngResult(data, 8);
  assert.equal(got.length, 2, "only the valid http(s) records survive");
  assert.equal(got[0].snippet, "snippet");
  assert.equal(got[1].snippet, undefined, "a non-string content must not be sliced");
  assert.equal(got[1].title, undefined);
});

test("parseSearxngResult: empty → []", () => {
  assert.deepEqual(parseSearxngResult({}, 8), []);
  assert.deepEqual(parseSearxngResult({ results: [] }, 8), []);
});

test("parseSearxngResult: caps at maxResults", () => {
  const data = {
    results: Array.from({ length: 20 }, (_, i) => ({
      url: `https://x${i}.com`,
      title: "x",
      content: "desc",
      engine: "google",
    })),
  };
  const got = parseSearxngResult(data, 5);
  assert.equal(got.length, 5);
});

test("parseMojeekResult: response.results → sources", () => {
  // The vendor's JSON carries `pdate` (unix seconds) and a human-readable
  // `date`; neither is ISO-8601, so the parser converts instead of passing a
  // formatted string through as `publishedAt`.
  const data = {
    response: {
      results: [
        { url: "https://a.com", title: "A", desc: "desc A", pdate: 1704067200, date: "Mon Jan 01 00:00:00 2024" },
        { url: "https://b.com", title: "B", desc: "desc B" },
        { title: "No URL" }, // skipped
      ],
    },
  };
  const got = parseMojeekResult(data, 8);
  assert.equal(got.length, 2);
  assert.equal(got[0].url, "https://a.com");
  assert.equal(got[0].title, "A");
  assert.equal(got[0].snippet, "desc A");
  assert.equal(got[0].publishedAt, "2024-01-01T00:00:00.000Z");
  assert.equal("publishedAt" in got[1], false);
});

test("parseMojeekResult: empty → []", () => {
  assert.deepEqual(parseMojeekResult({}, 8), []);
  assert.deepEqual(parseMojeekResult({ response: {} }, 8), []);
  assert.deepEqual(parseMojeekResult({ response: { results: [] } }, 8), []);
});

test("parseMojeekResult: caps at maxResults", () => {
  const data = {
    response: {
      results: Array.from({ length: 20 }, (_, i) => ({
        url: `https://x${i}.com`,
        title: "x",
        desc: "desc",
      })),
    },
  };
  const got = parseMojeekResult(data, 5);
  assert.equal(got.length, 5);
});

test("parallelParseLimit: a plan keeps room for every facet", () => {
  assert.equal(parallelParseLimit({ maxResults: 8 }), 8);
  assert.equal(parallelParseLimit({ maxResults: 8, searchPlan: { queries: ["a", "b", "c"] } }), 24);
  assert.equal(parallelParseLimit({ maxResults: 100, searchPlan: { queries: ["a", "b"] } }), 200);
  assert.equal(parallelParseLimit({}), 8);
});
