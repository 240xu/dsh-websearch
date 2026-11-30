#!/usr/bin/env node
/**
 * Measure how much visible text real pages carry, to check the shell threshold.
 *
 * Fetches each URL through the plugin's own fetch provider (no reader), records
 * HTML bytes, visible text length and whether the shell rule would fire, and
 * with the reader enabled records the rendered length for the pages it affects.
 *
 * Usage: node scripts/page-text-scan.mjs [--out eval/pages.json] [--timeout 15000]
 */
import { writeFileSync } from "node:fs";
import { createEgressFetchProvider, visibleTextLength } from "../lib/web-fetch.js";

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? fallback : args[index + 1];
};

const OUT = flag("out", "eval/pages.json");
const TIMEOUT = Number(flag("timeout", "12000"));

const PAGES = [
  // Server-rendered documentation and reference: the control group.
  ["docs", "https://nodejs.org/en/learn/getting-started/introduction-to-nodejs"],
  ["docs", "https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Promise"],
  ["docs", "https://react.dev/learn"],
  ["docs", "https://vuejs.org/guide/introduction.html"],
  ["docs", "https://docs.python.org/3/library/asyncio.html"],
  ["reference", "https://en.wikipedia.org/wiki/WebAssembly"],
  ["reference", "https://www.rfc-editor.org/rfc/rfc9110.html"],
  ["blog", "https://blog.rust-lang.org/"],
  ["blog", "https://simonwillison.net/"],
  ["repo", "https://github.com/nodejs/node"],
  ["package", "https://www.npmjs.com/package/vite"],
  ["news", "https://news.ycombinator.com/"],
  ["qa", "https://stackoverflow.com/questions/tagged/rust"],
  // JavaScript-rendered applications: the group the shell rule targets.
  ["spa", "https://excalidraw.com/"],
  ["spa", "https://app.diagrams.net/"],
  ["spa", "https://linear.app/"],
  ["spa", "https://www.figma.com/"],
  ["spa", "https://airtable.com/"],
  ["spa", "https://trello.com/"],
  ["spa", "https://miro.com/"],
  ["spa", "https://www.notion.so/"],
  ["spa", "https://vercel.com/"],
];

const plain = createEgressFetchProvider({ timeoutMs: TIMEOUT, maxBodyChars: 400_000 });
const withReader = createEgressFetchProvider({
  timeoutMs: TIMEOUT,
  maxBodyChars: 400_000,
  resolveReader: () => ({ enabled: true, baseURL: "https://r.jina.ai" }),
});

const rows = [];
for (const [kind, url] of PAGES) {
  const row = { kind, url, status: "ok" };
  try {
    const raw = await plain.fetch({ url }, AbortSignal.timeout(TIMEOUT + 2000));
    row.htmlBytes = raw.body.content.length;
    row.visible = visibleTextLength(raw.body.content);
    row.shellRuleFires = raw.body.kind === "html" && row.visible < 200;
    if (row.shellRuleFires) {
      try {
        const rich = await withReader.fetch({ url }, AbortSignal.timeout(TIMEOUT + 8000));
        row.readerChars = rich.body.content.length;
        row.readerKind = rich.body.kind;
      } catch (error) {
        row.readerStatus = String(error?.code ?? error?.message ?? error).slice(0, 80);
      }
    }
  } catch (error) {
    row.status = String(error?.code ?? error?.message ?? error).slice(0, 80);
  }
  rows.push(row);
  const detail = row.status === "ok"
    ? `html=${row.htmlBytes} visible=${row.visible}${row.shellRuleFires ? ` SHOULD-READ reader=${row.readerChars ?? row.readerStatus}` : ""}`
    : row.status;
  process.stdout.write(`${kind.padEnd(10)} ${url.padEnd(72)} ${detail}\n`);
}

writeFileSync(OUT, JSON.stringify({ scannedAt: new Date().toISOString(), timeoutMs: TIMEOUT, rows }, null, 2));
process.stdout.write(`\nwrote ${OUT}\n`);
