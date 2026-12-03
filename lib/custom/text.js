// custom/text.js — read a record list rendered as labeled text blocks.
//
// MCP search servers commonly answer with markdown rather than JSON:
//
//   Title: DeepSeek Harness
//   URL: https://www.deepseek.com/en/harness/
//   Published: N/A
//   Highlights:
//     - first point
//
//   ---
//
//   Title: …
//
// Exa, TinyFish and several other hosted servers all use this family of shapes.
// The grammar is regular enough to read generically: a label line is
// `Name: value`, an indented or unprefixed line continues the previous value,
// and a line of three or more dashes separates records. Which labels carry the
// URL, title, snippet and date is the same question the JSON path asks, so the
// same five mapping fields answer it — the field names are line labels here.
//
// @module lib/custom/text.js

/** A label line: `Name: value`, name at most 40 characters, no leading bullet. */
const LABEL_RE = /^([A-Za-z][A-Za-z0-9 _-]{0,39}):[ \t]*(.*)$/;
/** Record separator: a line holding nothing but three or more dashes. */
const SEPARATOR_RE = /\n[ \t]*-{3,}[ \t]*\n/;
/** A value that is an http(s) URL. */
const URL_VALUE_RE = /^https?:\/\/\S+$/i;

/**
 * Parse labeled blocks into field maps.
 * @param {string} text
 * @returns {Array<Record<string,string>>}
 */
export function parseTextBlocks(text) {
  const blocks = String(text ?? "").split(SEPARATOR_RE);
  const records = [];
  for (const block of blocks) {
    const fields = {};
    let label;
    for (const line of block.split("\n")) {
      const match = LABEL_RE.exec(line);
      if (match !== null) {
        label = match[1].trim();
        fields[label] = match[2];
        continue;
      }
      // Continuation: keep raw lines so a multi-line snippet survives, but do
      // not let a block's leading blank lines become content.
      if (label !== undefined) fields[label] += "\n" + line;
    }
    const trimmed = Object.fromEntries(
      Object.entries(fields).map(([key, value]) => [key, String(value).replace(/\s+$/, "")]),
    );
    if (Object.keys(trimmed).length > 0) records.push(trimmed);
  }
  return records;
}

/** The first non-empty line of a value, with a leading markdown bullet removed. */
function firstLine(value) {
  const line = String(value ?? "")
    .split("\n")
    .map((part) => part.trim())
    .find((part) => part !== "" && part !== "-");
  return line === undefined ? undefined : line.replace(/^[-*]\s+/, "");
}

/**
 * Find the label whose values are URLs across the records.
 * @param {Array<Record<string,string>>} records
 * @returns {string|undefined}
 */
function urlLabelOf(records) {
  const labels = new Set(records.flatMap((record) => Object.keys(record)));
  for (const label of labels) {
    const values = records.map((record) => record[label]).filter((value) => typeof value === "string");
    if (values.length > 0 && values.some((value) => URL_VALUE_RE.test(value.trim()))) return label;
  }
  return undefined;
}

/**
 * Detect a labeled-text record list and derive the five mapping labels.
 *
 * The mapping field names are reused as line labels, so a custom backend saved
 * from this answer reads the same declaration shape as a JSON one.
 *
 * @param {string} text - the tool's text payload.
 * @param {number} [sampleSize] - records to consider.
 * @returns {{ records: Array<Record<string,string>>, mapping: object, count: number }|undefined}
 */
export function detectTextRecords(text, sampleSize = 5) {
  const records = parseTextBlocks(text);
  if (records.length === 0) return undefined;
  const sample = records.slice(0, Math.max(1, sampleSize));
  const urlLabel = urlLabelOf(sample);
  // Without a URL-bearing label this is prose, not a record list.
  if (urlLabel === undefined) return undefined;

  const other = (candidates, fallback) => {
    for (const candidate of candidates) {
      if (sample.some((record) => typeof record[candidate] === "string" && record[candidate].trim() !== "")) return candidate;
    }
    const labels = new Set(sample.flatMap((record) => Object.keys(record)));
    const pattern = candidates === TITLE_LABELS ? /(title|name|headline|heading|label)/i
      : candidates === DATE_LABELS ? /(date|published|pdate|updated|time)/i
        : /(highlight|snippet|description|summary|content|text|abstract|excerpt|body)/i;
    return [...labels].find((label) => pattern.test(label)) ?? fallback;
  };

  const mapping = {
    format: "text",
    resultsPath: "",
    urlField: urlLabel,
    titleField: other(TITLE_LABELS, "Title"),
    snippetField: other(SNIPPET_LABELS, "Text"),
    dateField: other(DATE_LABELS, "Date"),
  };
  const usable = sample.filter((record) => URL_VALUE_RE.test(String(record[urlLabel] ?? "").trim()));
  return { records: records.slice(0, sampleSize), mapping, count: usable.length };
}

const TITLE_LABELS = ["Title", "Name", "Headline", "Heading", "Label"];
const SNIPPET_LABELS = ["Highlights", "Snippet", "Description", "Summary", "Text", "Content", "Abstract"];
const DATE_LABELS = ["Published", "Date", "PublishedAt", "Updated", "Time"];

/**
 * Map labeled-text records onto the web seam's source records.
 * @param {Array<Record<string,string>>} records
 * @param {object} def - normalized custom backend (its `*Field` names are labels).
 * @param {number} maxResults
 * @returns {Array<{url:string,title?:string,snippet?:string,publishedAt?:string}>}
 */
export function textSourcesFromRecords(records, def, maxResults) {
  const sources = [];
  for (const record of records) {
    if (sources.length >= maxResults) break;
    const raw = record[def.urlField];
    const url = typeof raw === "string" ? raw.trim() : "";
    if (!/^https?:\/\//i.test(url)) continue;
    const title = firstLine(record[def.titleField]);
    const snippet = firstLine(record[def.snippetField]);
    const date = firstLine(record[def.dateField]);
    sources.push({
      url,
      ...(title !== undefined && title !== "" ? { title: title.slice(0, 300) } : {}),
      ...(snippet !== undefined && snippet !== "" ? { snippet: snippet.slice(0, 800) } : {}),
      // "N/A" is what several servers print for a missing field; not a date.
      ...(date !== undefined && date !== "" && !/^n\/?a$/i.test(date) ? { publishedAt: date } : {}),
    });
  }
  return sources;
}
