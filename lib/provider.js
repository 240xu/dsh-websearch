// provider.js — UnifiedSearchProvider: one ctx.web search provider (id "unified")
// that fans out to multiple backends concurrently and merges results. This
// keeps the seam's selection rule happy (only one provider is registered, so
// no WEB_PROVIDER_AMBIGUOUS error) while giving the user richer results than
// any single backend alone.
//
// Per-backend abort demotion: a single backend throwing WEB_ABORTED becomes a
// soft null (so other backends still contribute) — UNLESS the caller's own
// AbortSignal fired (then we rethrow WEB_ABORTED up to the seam). Non-abort
// failures are also soft: the provider stays usable as long as ≥1 backend
// returns sources. Only when every enabled backend fails do we throw
// WEB_PROVIDER_ERROR.
//
// Concurrency control: limits simultaneous backend calls to opts.concurrency (default 6).
// Per-backend timeout: each backend call is wrapped with opts.backendTimeoutMs
// (default 24000ms); the shared search deadline also caps later variants.

import { WebError } from "@deepseek-ai/dsh-web";
import { searchAborted, throwIfSearchAborted } from "./util/abort.js";
import {
  recordBackendRequest,
  recordBackendOutcome,
} from "./util/log.js";
import { dedupeSources, deferAliases, rerankSources } from "./util/rank.js";
import { freshnessBucketFor, isTimeSensitiveQuery, isoPublishedAt } from "./util/time.js";
import { normalizeFilters } from "./util/filters.js";
import { shapeQuery, resultHeader, TELEMETRY_TAG } from "./prompting.js";
import { cacheKeyFor } from "./cache.js";
import { foldBreaker, isCooled, cooledAnnotation } from "./breaker.js";
import { rateLimited, retryAfterMsFrom, keylessRejected } from "./util/failure-label.js";
import { rrfFuse } from "./rrf.js";
import { isComplexQuery, deriveSubQueries, deriveThoroughQueries } from "./multiquery.js";
import { failureLabel } from "./util/failure-label.js";
import { invalidBaseURL } from "./util/base-url.js";
import { sanitizeError } from "./util/redact.js";
import { rankThorough } from "./thorough-rank.js";

const PROVIDER_ID = "unified";
// Thorough query variants and ranking share one cache generation; other tiers
// keep their historical mode strings.
const THOROUGH_CACHE_VERSION = "thorough-v2";
const DEGRADED_TTL_S = 60;

/** Each facet maps successful backend IDs to whether they supplied a usable URL.
 * Empty successes cover an attempted query but do not provide independent sources.
 * This is separate from history/health, which fold successes across facets. */
function cacheCoverage(facets, candidates, health, cooled) {
  const expected = new Set();
  for (const { id } of candidates) {
    const outcome = health.get(id) ?? cooled.get(id);
    if (!outcome?.credentialMissing && !outcome?.keylessRejected) expected.add(id);
  }
  let coverage = "full";
  for (const facet of facets) {
    if (!facet.size) return "incomplete";
    let contributors = 0;
    let missing = false;
    for (const id of expected) {
      if (!facet.has(id)) missing = true;
      if (facet.get(id)) contributors++;
    }
    if (!missing) continue;
    if (expected.size >= 2 && contributors <= 1) coverage = "degraded";
    else if (coverage === "full") coverage = "partial";
  }
  return coverage;
}

// Per-backend timeout ceilings: ddg/scrapes and self-hosted
// SearXNG instances are the slowest to fail when unreachable — the configured
// global timeout lets one dead backend stall the whole fan-out tail. The effective
// timeout is min(override, backendTimeoutMs), so an operator's shorter global
// timeout always wins.
// A live DDG fetch through the TLS forwarder measured 7.7s, so a 5s ceiling
// killed slow-but-working scrapes; ddg gets 8s.
// searxng also gets 8s here: the public instances we use are slower than
// searx.be, and a hard 5s cap killed them mid-fetch in our probes.
const BACKEND_TIMEOUT_OVERRIDES_MS = {
  ddg: 8000,
  searxng: 8000,
};

/** Effective per-backend timeout = min(override ?? ∞, global). Exported for tests. */
export function effectiveBackendTimeoutMs(id, backendTimeoutMs) {
  const override = BACKEND_TIMEOUT_OVERRIDES_MS[id];
  return Number.isFinite(override) ? Math.min(override, backendTimeoutMs) : backendTimeoutMs;
}

// All-fail error composition: how many per-backend reasons to inline before
// collapsing the rest into a "+N more" marker. The marker must also name
// cooled-skipped backends, not just the first four direct failures.
const MAX_FAILURE_DETAILS = 4;

// Module-level per-backend health telemetry (id -> entry), updated on every
// backend completion during a real search. Purely passive: nothing writes here
// outside search(), so the read-only /api/unified-search/health route can
// report the LAST known reachability without firing probes or burning quota.
// Entry shape: { ok: boolean, at: ms, ms: duration, count?: number,
//                error?: string (already truncated to 80), lastOkAt: ms|null }
const latestBackendHealth = new Map();

/** Read-only access for the health route (never mutate the returned map). */
export function getLatestBackendHealth() {
  return latestBackendHealth;
}

/** Append one entry to the search history with the shape every caller needs.
 * Four call sites (cache hit, results, empty-but-successful, total failure)
 * differ only in `resultCount` and the per-backend counters. */
function recordHistory(history, query, resultCount, backendsOk, backendsTotal) {
  history?.record({ query, time: Date.now(), resultCount, backendsOk, backendsTotal });
}

function recordBackendHealth(id, entry, breakerCfg, opts = {}) {
  const prev = latestBackendHealth.get(id);
  const settledAt = Number.isFinite(entry?.at) ? entry.at : 0;
  const foldedAt = Number.isFinite(prev?.lastFoldedAt) ? prev.lastFoldedAt : 0;
  if (settledAt > 0 && settledAt < foldedAt) {
    // Two searches can settle in one order and fold in another. A later-folded
    // outcome that settled earlier is stale: folding its success would erase a
    // newer failure/cooldown, and its failure would invent a streak after a
    // newer success.
    return;
  }
  // `null` means the operator disabled the breaker. Still count consecutive
  // failures for diagnostics, but never publish a cooldown the provider does
  // not honour; otherwise health/history would show `cooled: true` while the
  // backend keeps being called.
  const breaker = entry.credentialMissing === true
    // A missing key is a configuration state, not an outage: keep the current
    // breaker counters and only publish the diagnostic entry.
    ? { failCount: Number(prev?.failCount) || 0, cooledUntil: Number(prev?.cooledUntil) || 0 }
    : breakerCfg === null
      ? { failCount: entry.ok === true ? 0 : (Number(prev?.failCount) || 0) + 1, cooledUntil: 0 }
      : foldBreaker(prev, entry.ok === true, entry.at, breakerCfg, opts);
  latestBackendHealth.set(id, {
    ...entry,
    lastFoldedAt: Math.max(settledAt, foldedAt),
    lastOkAt: entry.ok === true ? entry.at : (prev && prev.lastOkAt) || null,
    failCount: breaker.failCount,
    cooledUntil: breaker.cooledUntil,
    // Persist the classification so a later full-cooldown decision can
    // distinguish quota failures from ordinary outages and from a keyless
    // permission refusal (which cannot be fixed by retrying after a wait).
    rateLimited: opts.rateLimited === true,
    keylessRejected: opts.keylessRejected === true,
    credentialMissing: entry.credentialMissing === true,
  });
}

/**
 * Read-only access to one backend's breaker state (failCount / cooledUntil).
 */
export function getBackendBreaker(id) {
  const e = latestBackendHealth.get(id);
  return e ? { failCount: e.failCount ?? 0, cooledUntil: e.cooledUntil ?? 0 } : { failCount: 0, cooledUntil: 0 };
}

/**
 * Whether a variant may start. Variant 1 needs at least a small slice
 * (a 1 ms clock tick at the 1 s minimum must not skip the whole search, but
 * a 1 ms backend attempt would only produce timeout noise); later variants
 * need the full floor.
 * @param {number} variantIndex
 * @param {number} remaining
 * @param {number} minVariantBudgetMs
 * @returns {boolean}
 */
export function shouldStartVariant(variantIndex, remaining, minVariantBudgetMs) {
  const floor = variantIndex === 0 ? Math.min(50, minVariantBudgetMs) : minVariantBudgetMs;
  return remaining >= floor;
}

/**
 * Whether a variant actually started at least one backend. A variant whose
 * deadline expired between admission and the first backend start only has
 * `skipped` telemetry and must not count as attempted.
 * @param {Array<{ skipped?: boolean }>} telemetry
 * @returns {boolean}
 */
export function variantStarted(telemetry) {
  return telemetry.some((entry) => entry.skipped !== true);
}

/**
 * Simple concurrency limiter using a semaphore pattern.
 * No external dependency needed.
 */
// Exported for tests.
export function createLimiter(concurrency) {
  // A zero/negative limit would leave every queued backend unresolved with
  // no timeout to rescue it. Config and the GUI validate [1,10], but the
  // limiter also receives values from hand-written profiles and embedders.
  const maxRunning = Math.max(1, Math.floor(Number(concurrency) || 1));
  const queue = [];
  let running = 0;
  
  return function limit(fn) {
    return new Promise((resolve, reject) => {
      queue.push({ fn, resolve, reject });
      process();
      
      function process() {
        while (running < maxRunning && queue.length > 0) {
          const { fn, resolve, reject } = queue.shift();
          running++;
          // 必须 .then(fn) 而非 Promise.resolve(fn())——后者先执行
          // fn()，同步抛出（如 runBackend 的 baseURL 校验在创建 timeout 之前 throw）
          // 会逃出本函数：running 已 ++ 却永不 --（finally 没挂上），leaked 计数
          // ≥ concurrency 后所有后续任务永久排队，且 timeoutId 未创建 → 超时也救不了
          // （实测全挂起 exit=13）。.then(fn) 把同步抛出转为 rejection 落进 finally。
          Promise.resolve().then(fn).then(resolve).catch(reject).finally(() => {
            running--;
            process();
          });
        }
      }
    });
  };
}

/**
 * PHASE 1 (collect): fold settled fan-out results into the raw merge inputs.
 * Sources keep fan-out priority order; dedupe/rank over the FULL set happens
 * later (a mid-merge maxResults cap would silently drop later backends'
 * entries before cross-backend fill-in and ranking could see them).
 * URL scheme whitelist is enforced here — javascript:/data: payloads from
 * compromised or poisoned backends never reach model/GUI consumers.
 */
function collectFanoutResults(results, eligible, signal, thorough = false) {
  const perBackend = [];
  const successes = new Map();
  let mergedContent;
  let hardAborted = false;
  let hardError = null;
  const failures = [];

  let backendIndex = 0;
  for (const settled of results) {
    const id = eligible[backendIndex]?.id ?? "unknown";
    backendIndex++;
    if (settled.status === "fulfilled") {
      if (mergedContent === undefined && typeof settled.value?.content === "string" && settled.value.content.length > 0) {
        mergedContent = settled.value.content;
      }
      const list = Array.isArray(settled.value?.sources) ? settled.value.sources : [];
      const safe = [];
      for (const src of list) {
        if (src && typeof src.url === "string" && /^https?:\/\//i.test(src.url) && URL.canParse(src.url)) safe.push(src);
      }
      successes.set(id, successes.get(id) || safe.length > 0);
      perBackend.push(safe);
    } else {
      const err = settled.reason;
      perBackend.push([]);
      if (err instanceof WebError && err.code === "WEB_ABORTED") {
        // Per-backend abort -> soft unless the caller signal fired.
        if (signal?.aborted === true) hardAborted = true;
        else failures.push({ id, err });
      } else {
        failures.push({ id, err });
        if (hardError === null) hardError = err;
      }
    }
  }
  if (thorough) {
    return { lists: perBackend, successes, mergedContent, hardAborted, hardError, failures };
  }
  // Rank-major round-robin: every backend's #1 precedes any backend's #2.
  // Concatenating whole lists let the first two backends fill the cap and
  // starve the rest; this mirrors dsh-tool-web's mergeSearchResults.
  const collected = [];
  const longest = perBackend.reduce((n, list) => Math.max(n, list.length), 0);
  for (let rank = 0; rank < longest; rank += 1) {
    for (const list of perBackend) {
      if (list[rank] !== undefined) collected.push(list[rank]);
    }
  }
  return { collected, successes, mergedContent, hardAborted, hardError, failures };
}

/**
 * Build the UnifiedSearchProvider.
 *
 * @param {object} deps
 * @param {object} deps.ctx          the Cordis plugin context
 * @param {Function} deps.resolveOptions  () => resolved options snapshot
 * @param {object} deps.backends     keyed backend registry
 */
/**
 * One diagnostics line for both the result and empty-result paths. The result
 * path additionally marks a backend that just crossed the breaker threshold
 * and a backend skipped by the shared budget; the empty path historically did
 * neither, and both spellings must stay stable because the line is model-visible.
 * @param {Array<object>} folded folded telemetry rows
 * @param {{cooledParts?: string[], facetNote?: string, annotateCooled?: boolean, annotateSkipped?: boolean}} options
 * @returns {string}
 */
function telemetryLine(folded, options = {}) {
  const {
    cooledParts = [], facetNote = "", annotateCooled = false, annotateSkipped = false,
  } = options;
  const parts = folded.slice(0, 12).map((t) => {
    if (annotateSkipped && t.skipped === true) return t.id + " ⏭budget";
    if (t.ok) return t.id + " ✓" + t.ms + "ms/" + t.count;
    const label = failureLabel(t.id, t.error, latestBackendHealth.get(t.id))
      ?? (t.error ? String(t.error).slice(0, 40) : "");
    if (!annotateCooled) return t.id + " ✗" + t.ms + "ms" + (label ? " (" + label + ")" : "");
    const cooledNow = cooledAnnotation(latestBackendHealth.get(t.id), Date.now());
    return t.id + " ✗" + t.ms + "ms" + (label ? " (" + label + ")" : "") + (cooledNow ? " " + cooledNow : "");
  }).concat(cooledParts);
  if (folded.length > 12) parts.push(`… +${folded.length - 12}`);
  return "[websearch backends]" + TELEMETRY_TAG + " " + parts.join(" · ") + facetNote;
}

/** Drop non-ISO publisher dates and normalize the rest to UTC ISO-8601. */
const SOURCE_TITLE_MAX = 300;
const SOURCE_TEXT_MAX = 800;
const SOURCE_DATE_MAX = 40;

/**
 * One line of model-visible source metadata. Backend titles/snippets are
 * untrusted: newlines would forge extra source lines, and `](` would forge a
 * markdown link inside the label the host renders verbatim.
 * @param {unknown} value
 * @param {number} limit
 * @returns {string|undefined}
 */
function sanitizeSourceText(value, limit) {
  if (typeof value !== "string") return undefined;
  const cleaned = value
    .replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\]\(/g, "] (");
  return cleaned === "" ? undefined : cleaned.slice(0, limit);
}

/**
 * Re-encode characters that would break the host's `[label](url)` rendering.
 * @param {unknown} value
 * @returns {string|undefined}
 */
function sanitizeSourceUrl(value) {
  try {
    // encodeURIComponent leaves parentheses intact; the host wraps the URL
    // in a markdown destination, so they must be percent-encoded explicitly.
    return new URL(String(value)).toString()
      .replace(/[()\s]/g, (ch) => (ch === "(" ? "%28" : ch === ")" ? "%29" : "%20"));
  } catch {
    return undefined;
  }
}

function finalizeSources(sources) {
  return sources.map((source) => {
    const url = sanitizeSourceUrl(source.url);
    if (url === undefined) return undefined;
    const out = { ...source, url };
    for (const [field, limit] of [["title", SOURCE_TITLE_MAX], ["snippet", SOURCE_TEXT_MAX], ["summary", SOURCE_TEXT_MAX]]) {
      const value = sanitizeSourceText(source[field], limit);
      if (value === undefined) delete out[field];
      else out[field] = value;
    }
    const iso = isoPublishedAt(source.publishedAt);
    if (iso !== undefined && iso.length <= SOURCE_DATE_MAX) out.publishedAt = iso;
    else delete out.publishedAt;
    return out;
  }).filter((source) => source !== undefined);
}

export function createUnifiedSearchProvider({ ctx, resolveOptions, backends, cache, history }) {
  // Custom MCP backends are implementation objects carried in the resolved
  // options map, not entries in the static built-in registry. Both shapes
  // must be searched, counted and health-reported through one lookup.
  const backendFor = (id, opts) => {
    const builtin = backends[id];
    if (builtin !== undefined) return builtin;
    const custom = opts?.backends?.[id];
    return custom !== undefined && typeof custom.search === "function" ? custom : undefined;
  };
  return {
    id: PROVIDER_ID,
    // Official provider pickers render these; the title names the plugin so
    // a picker entry is attributable when several providers are installed.
    title: "dsh-websearch",
    description: {
      en: "dsh-websearch plugin: aggregates multiple web-search backends with URL dedupe, optional reranking and a local disk cache.",
      zh: "dsh-websearch 插件：聚合多个网页搜索后端，按 URL 去重，可选重排与本地磁盘缓存。",
    },

    available() {
      const opts = resolveOptions();
      // Provider is usable iff at least one enabled backend is available.
      for (const id of opts.enabledBackends) {
        const be = backendFor(id, opts);
        if (!be) continue;
        const beOpts = opts.backends?.[id] ?? {};
        if (be.available(beOpts) === true) return true;
      }
      return false;
    },

    /**
     * Whether a search can actually run now (the host's picker readiness).
     * A key-gated backend counts only when its credential resolves; this never
     * performs a network request.
     * @param {string} [llmProvider] - the model route the search serves.
     *   Accepted for the seam's `ready(llmProvider)` call; this plugin uses
     *   deployment-wide credentials, so the route does not change the answer.
     * @returns {Promise<boolean>}
     */
    async ready(llmProvider) {
      const opts = resolveOptions();
      for (const id of opts.enabledBackends) {
        const be = backendFor(id, opts);
        if (!be) continue;
        const beOpts = opts.backends?.[id] ?? {};
        if (be.available(beOpts) !== true) continue;
        if (beOpts.requiresKey !== true) return true;
        // A backend whose credential the host authorizes for it (DeepSeek's
        // account-or-key pair) answers through its own probe; the others read
        // the credential store by reference.
        const probe = typeof beOpts.credentialAvailable === "function"
          ? beOpts.credentialAvailable
          : beOpts.resolveApiKey;
        try {
          if (await probe?.()) return true;
        } catch { /* an unreadable credential is not ready */ }
      }
      return false;
    },

    /**
     * Fan out to all enabled & available backends concurrently, merge results
     * (URL-dedup, keep first-seen snippet/title), enforce maxResults.
     *
     * @param {WebSearchRequest} request
     * @param {AbortSignal} signal
     * @returns {Promise<WebSearchResult>}
     */
    async search(request, signal) {
      throwIfSearchAborted(signal);
      const opts = resolveOptions();
      if (opts.domainFilterError !== undefined) {
        throw new WebError("unified search: " + opts.domainFilterError, "WEB_PROVIDER_ERROR");
      }
      const filters = normalizeFilters({
      ...(opts.filters ?? {}),
      ...(request?.filters ?? {}),
      });
        // The host sends its deployment cap as request.maxResults; the card's
        // numResults is the user's requested count. Neither alone is right:
        // cap wins when smaller (never exceed the deployment limit), the user
        // value wins when smaller (settings must actually take effect).
        const hostCap = Number(request?.maxResults);
        const userMax = opts.numResults === undefined || opts.numResults === null
          ? Number.POSITIVE_INFINITY
          : Number(opts.numResults);
        // `official` leaves the count to the consumer (the tool always sends
        // maxResults); every other tier keeps the user's explicit count as an
        // upper bound, but never exceeds the host cap.
        const finiteCaps = [hostCap, userMax].filter((n) => Number.isFinite(n) && n > 0);
        const boundedMax = finiteCaps.length > 0 ? Math.max(1, Math.min(...finiteCaps)) : 10;
        let effReq = { ...request, maxResults: boundedMax };
      // `official` passes the model's exact query: the official consumer owns
      // query construction, and provider-level rewriting can change a quoted
      // phrase or a product name. `balanced`/`thorough` strip only
      // conversational prefixes (see prompting.js).
      if (opts.queryShaping !== false) {
        effReq.query = shapeQuery(effReq.query);
        // 整形后为空（"搜索"/"search" 等寒暄独词被剥光）→ 早拒。
        // 不拒会：①空串扇出全部后端 ②不同原始查询共享 "" 缓存键（别名污染）
        // ③落入 all-backends-failed(0) 的误导错误。
        if (!effReq.query) {
          throw new WebError(
            "unified search: empty query after shaping (the request contained only fillers like \"search\")",
            "WEB_PROVIDER_ERROR",
          );
        }
      } else if (typeof effReq.query !== "string" || effReq.query.trim() === "") {
        throw new WebError("unified search: empty query", "WEB_PROVIDER_ERROR");
      }
      if (Object.keys(filters).length > 0) effReq = { ...effReq, filters };
      const maxResults = effReq.maxResults;
      // `truncated` means the SEAM dropped sources to honour request.maxResults
      // (dsh-web/src/types.ts); a provider-side cut to the user's numResults is
      // a preference, not seam truncation.
      const seamBound = Number.isFinite(hostCap) && hostCap > 0 ? hostCap : Number.POSITIVE_INFINITY;
      const concurrency = opts.concurrency ?? 6;
      const backendTimeoutMs = opts.backendTimeoutMs ?? 24000;

      // Coverage / multiQuery gates (both default OFF; ARAGOG (arXiv:2404.01037)
      // warns blind multi-query degrades, so the gate is deliberately strict).
      const coverage = opts.deepCoverage === true;
      const thorough = opts.intervention === "thorough";
      // Per-backend widening: fetch more per backend, dedupe down afterwards.
      const backendMaxResults = coverage ? Math.ceil(maxResults * 1.5) : maxResults;
      const thoroughMulti = thorough && opts.multiQueryEnabled === true;
      const multiGate = opts.multiQueryEnabled === true && isComplexQuery(effReq.query);
      const derived = thoroughMulti
        ? deriveThoroughQueries(effReq.query)
        : (multiGate ? deriveSubQueries(effReq.query) : [effReq.query]);
      // A gate-true query can still derive zero useful variants ("C vs Rust"
      // drops the one-character "C"). Treat that as single-query instead of
      // flipping cacheMode and paying for a duplicate cache entry.
      const useMulti = derived.length > 1;
      const variants = useMulti ? derived : [effReq.query];
      // Result-presentation language also keys the cache: two raw queries can
      // shape to the same string ("请搜索 cats" / "cats") while the header
      // language follows the raw request.
      const queryLanguage = /[\u4e00-\u9fff]/.test(String(request?.query ?? "")) ? "zh" : "en";
      // Cache-key mode marker: different coverage/multiQuery settings must not
      // serve each other's cached results.
      const cacheMode = (useMulti ? "multi" : "single")
        + (coverage ? "+coverage" : "")
        + (thorough ? `+${THOROUGH_CACHE_VERSION}` : "");

      // Disk cache: keyed on the shaped query, filters, effective
      // maxResults, ordered backends, mode and every result-affecting option
      // (tier, domains, host bound, per-backend URL/model). A hit
      // short-circuits the fan-out; sources are byte-identical and content
      // carries an age note unless resultTelemetry is off. Cache failures
      // never break the search.
      //
      // Time-sensitive queries ("latest X", "price", "today") get a freshness
      // window of their own: the window index enters the key, so an answer from
      // the previous window can never be replayed, and a configured window of 0
      // bypasses the cache entirely for them.
      const freshnessWindowS = Number(opts.timeSensitiveCacheTtlS ?? 300);
      // `cacheTtl: 0` means no-store, so it must skip the cache instead of relying
      // on a zero lifetime: with a zero TTL the entry still got written, and a
      // later settings change would serve it as if it had been cached deliberately.
      const cacheTtlS = Number(opts.cacheTtlS ?? 900);
      const timeSensitive = isTimeSensitiveQuery(effReq.query);
      const cacheEnabled = opts.cacheEnabled === true && cache && cacheTtlS > 0
        && !(timeSensitive && freshnessWindowS === 0);
      let cacheKey = null;
      if (cacheEnabled) {
        // Result-affecting options belong in the key; otherwise a settings
        // change is masked by a hit within the cache TTL. resolveOptions()
        // owns the field list; this layer only flattens it.
        const resultOptions = { ...opts.cacheKeyFields };
        for (const id of opts.enabledBackends ?? []) {
          for (const [k, v] of Object.entries(opts.backendCacheKeyFields?.[id] ?? {})) {
            resultOptions[`${id}.${k}`] = v;
          }
        }
        resultOptions.queryLanguage = queryLanguage;
        // The same min(host,user) can come from different host bounds; the
        // truncated flag is relative to the host bound, so key it too.
        resultOptions.hostMaxResults = Number.isFinite(hostCap) && hostCap > 0 ? hostCap : null;
        // Time bucket for time-sensitive queries only; ordinary keys keep their
        // existing shape, and the clock is read only when it matters.
        if (timeSensitive) {
          const freshness = freshnessBucketFor(effReq.query, Date.now(), freshnessWindowS * 1000);
          if (freshness !== null) resultOptions.freshnessBucket = freshness.bucket;
        }
        cacheKey = cacheKeyFor({ query: effReq.query, filters, maxResults, backends: opts.enabledBackends, mode: cacheMode, resultOptions });
        const hit = cache.get(cacheKey);
        const expired = hit?.value?.coverage === "degraded" && hit.age >= Math.min(cacheTtlS, DEGRADED_TTL_S);
        if (hit && !expired && Array.isArray(hit.value?.sources) && hit.value.sources.length > 0) {
          // Defense in depth: the fresh path drops non-http(s) schemes before
          // merge; a tampered cache file must not bypass that whitelist.
          const safeSources = finalizeSources(hit.value.sources.filter(
            (src) => src && typeof src.url === "string" && /^https?:\/\//i.test(src.url),
          ));
          if (safeSources.length === 0) {
            // whole entry poisoned or filtered empty -> treat as a miss
            cacheKey = null;
          } else {
          let hitContent = typeof hit.value.content === "string" ? hit.value.content : undefined;
          // `official` promises no provider-added text (the consumer owns
          // presentation), so the diagnostic cache note follows `resultTelemetry`
          // rather than being appended unconditionally.
          if (opts.resultTelemetry !== false && opts.intervention !== "official") {
            const partial = hit.value.coverage === "partial" || hit.value.coverage === "degraded";
            const cacheNote = `[websearch cache] cache hit, age ${hit.age}s${partial ? " · partial coverage" : ""}`;
            hitContent = hitContent === undefined ? cacheNote : hitContent + "\n\n" + cacheNote;
          }
          // Replay the fan-out's own counters instead of fabricating 1/1: a
          // cache hit for a four-backend search must report all four backends.
          const hitOk = Number.isInteger(hit.value.backendsOk) ? hit.value.backendsOk : 1;
          const hitTotal = Number.isInteger(hit.value.backendsTotal) ? hit.value.backendsTotal : 1;
          recordHistory(history, request?.query, safeSources.length, hitOk, hitTotal);
          return {
            sources: safeSources,
            ...(hitContent !== undefined ? { content: hitContent } : {}),
            truncated: hit.value.truncated === true,
          };
          }
        }
      }

      // Pick enabled & available backends. With the breaker enabled, a
      // backend inside its 60s cooldown window is skipped (annotated in
      // telemetry as "id ⏸cooled"). Fail-open: if EVERY candidate is cooled,
      // run them all anyway — the breaker must never make search worse than
      // no breaker. The pick is shared by every query variant.
      const breakerCfg = opts.breakerEnabled === false ? null : {
        threshold: opts.breakerThreshold,
        cooldownMs: opts.breakerCooldownMs,
      };
      const nowMs = Date.now();
      const candidates = [];
      for (const id of opts.enabledBackends) {
        const be = backendFor(id, opts);
        if (!be) continue;
        const beOpts = opts.backends?.[id] ?? {};
        const avail = be.available(beOpts);
        if (!avail) continue;
        candidates.push({ id, backend: be, beOpts });
      }
      const cooled = new Map();
      const rateLimitedCooled = new Map();
      let eligible = candidates;
      if (breakerCfg) {
        const active = candidates.filter((c) => {
          const entry = latestBackendHealth.get(c.id);
          if (isCooled(entry, nowMs)) {
            cooled.set(c.id, entry);
            if (entry?.rateLimited === true) rateLimitedCooled.set(c.id, entry);
            return false;
          }
          return true;
        });
        // A rate-limited/quota backend must never be re-hit while its cooldown
        // is open, even in a mixed outage. Only the non-quota cooled backends
        // keep the historical fail-open behaviour; when nothing usable remains
        // and at least one cooldown is quota-driven, fail fast with a retry hint.
        // A backend in a non-quota cooldown stays out of the fan-out while any
        // healthy backend remains: retrying it every search made the breaker
        // inert (three failures in a row never actually stopped the calls).
        // Only when EVERYTHING is cooling do we fail open — refusing to search
        // at all is worse than re-hitting a backend that might have recovered.
        const cooledReusable = [...cooled.entries()]
          .filter(([, e]) => e?.rateLimited !== true)
          .map(([id]) => candidates.find((c) => c.id === id))
          .filter(Boolean);
        const failOpen = active.length > 0 ? active : cooledReusable;
        if (failOpen.length > 0) eligible = failOpen;
        else if (rateLimitedCooled.size > 0) {
          const until = Math.max(...[...rateLimitedCooled.values()].map((e) => e?.cooledUntil ?? 0));
          const waitS = Math.max(0, Math.ceil((until - nowMs) / 1000));
          // Distinguish a real quota/rate-limit cooldown from a keyless
          // permission refusal: retrying the latter after N seconds cannot
          // succeed without configuring a key.
          const keyless = [...rateLimitedCooled.values()].some((e) => e?.keylessRejected === true);
          recordHistory(history, request?.query, 0, 0, candidates.length);
          if (keyless) {
            throw new WebError(
              "unified search: all backends need an API key (keyless access is unavailable); add a key or enable another backend",
              "WEB_PROVIDER_ERROR",
            );
          }
          throw new WebError(
            `unified search: all backends are rate-limited; retry after ~${waitS}s`,
            "WEB_PROVIDER_ERROR",
          );
        } else {
          // Pure non-quota outage: keep fail-open so a breaker can never make
          // search worse than no breaker.
          eligible = candidates;
          cooled.clear();
        }
      }

      if (eligible.length === 0) {
        recordHistory(history, request?.query, 0, 0, candidates.length);
        const registered = (opts.enabledBackends ?? []).filter((id) => backendFor(id, opts) !== undefined).length;
        throw new WebError(
          registered === 0
            ? "unified search: none of the enabled backend ids is registered"
            : "unified search: no enabled backend is available (missing API key or unsupported config)",
          "WEB_PROVIDER_UNAVAILABLE",
        );
      }

      // Run ONE query variant through the full fan-out: breaker-aware backend
      // execution under the per-variant limiter, then PHASE 1 collect. The
      // internal abort/timeout semantics are unchanged from v2.7.
      const fanoutVariant = async (variantReq, variantBudgetMs = Number.POSITIVE_INFINITY, deadline = Number.POSITIVE_INFINITY, eligibleList = eligible) => {
        const telemetry = [];
        // Health is folded once per backend per SEARCH, after every variant
        // finished: recording per variant let one multi-query search trip the
        // 3-failure breaker (and inflate history counters) by itself.
        const health = [];
        const limit = createLimiter(concurrency);
        const runBackend = ({ id, backend, beOpts, hooks }) => {
          const startedAtMs = Date.now();
          // Trust boundary: baseURL is operator-configurable and API keys are sent to it.
          // Enforce http(s); plain http only for private hosts (self-hosted SearXNG).
          // Reject embedded credentials. Failure is a per-backend soft error.
          if (beOpts.baseURL !== undefined) {
            const invalid = invalidBaseURL(beOpts.baseURL);
            if (invalid !== undefined) {
              const reason = `backend "${id}" has an invalid baseURL: ${invalid}`;
              // This throw happens before the timeout/attempt telemetry below;
              // record it so `variantStarted` does not misread the empty
              // telemetry as a budget skip and mask the configuration error.
              telemetry.push({ id, ok: false, ms: Date.now() - startedAtMs, error: sanitizeError(reason, 80) });
              throw new WebError(reason, "WEB_PROVIDER_ERROR");
            }
          }
          const controller = new AbortController();
          const mergedSignal = signal
            ? AbortSignal.any([signal, controller.signal])
            : controller.signal;
          const remainingNow = Number.isFinite(deadline) ? deadline - Date.now() : Number.POSITIVE_INFINITY;
          if (remainingNow <= 0) {
            const msg = "search budget exhausted (not started)";
            telemetry.push({ id, ok: false, skipped: true, ms: 0, error: msg });
            return Promise.reject(new WebError(`backend "${id}" ${msg}`, "WEB_PROVIDER_ERROR"));
          }
          // A queued backend must not even start after the caller cancelled:
          // the guard below would reject immediately, but backend.search()
          // would still run in the background.
          throwIfSearchAborted(signal);
          const configuredTimeoutMs = effectiveBackendTimeoutMs(id, backendTimeoutMs);
          const effectiveTimeoutMs = Math.max(1, Math.min(configuredTimeoutMs, variantBudgetMs, remainingNow));
          const timeoutId = setTimeout(() => controller.abort(), effectiveTimeoutMs);
          // A backend that ignores its signal (blackholed TCP, stuck proxy)
          // must not hold the whole fan-out past its budget. Race the call
          // against a guard that rejects on caller abort or timer abort; the
          // loser keeps running in the background, as before.
          let guardCleanup = () => {};
          const guard = new Promise((_, reject) => {
            if (signal?.aborted === true) {
              reject(searchAborted(signal));
              return;
            }
            const onCaller = () => reject(searchAborted(signal));
            const onTimeout = () => reject(new DOMException("backend timed out", "AbortError"));
            signal?.addEventListener("abort", onCaller, { once: true });
            controller.signal.addEventListener("abort", onTimeout, { once: true });
            guardCleanup = () => {
              signal?.removeEventListener("abort", onCaller);
              controller.signal.removeEventListener("abort", onTimeout);
            };
          });
          return Promise.race([
            // SearXNG's multi-instance split needs the effective budget to
            // divide it across candidates; without it the backend saw an
            // undefined budget and every instance got its own 4.5s.
            Promise.resolve().then(() =>
              backend.search(variantReq, mergedSignal, { ...beOpts, backendTimeoutMs: effectiveTimeoutMs }, hooks),
            ),
            guard,
          ])
            .then(
              (value) => {
                // A backend that resolves without a sources[] array is a
                // contract violation, not a successful zero-hit search; route
                // it through the failure path so telemetry/health agree.
                if (value === null || typeof value !== "object" || !Array.isArray(value.sources)) {
                  // A throw from the fulfilment handler bypasses the sibling
                  // rejection handler, so record the failure here as well.
                  const reason = `backend "${id}" returned no sources[]`;
                  telemetry.push({ id, ok: false, ms: Date.now() - startedAtMs, error: reason });
                  health.push({ id, ok: false, at: Date.now(), ms: Date.now() - startedAtMs, error: reason });
                  throw new WebError(reason, "WEB_PROVIDER_ERROR");
                }
                telemetry.push({ id, ok: true, ms: Date.now() - startedAtMs, count: value.sources.length });
                health.push({ id, ok: true, at: Date.now(), ms: Date.now() - startedAtMs, count: value?.sources?.length ?? 0 });
                return value;
              },
              (err) => {
                // A caller cancellation is not a backend outage: recording it
                // as a failure would let the stop button trip the breaker and
                // paint /health red. The outer throwIfSearchAborted(signal)
                // still propagates the cancellation to the caller.
                if (signal?.aborted === true) throw err;
                // Timeout classification happens BEFORE telemetry/health are
                // recorded: backends surface an internal timeout
                // as their own abort-flavored error ("unified search aborted",
                // raw AbortError, …); recording that text would disagree with
                // the final thrown "timed out after Nms" and make
                // "(unified search aborted)" read as if the user cancelled.
                const timedOut = controller.signal.aborted && !(signal && signal.aborted);
                // Only a timeout caused by the shared/variant budget is
                // exempt from the breaker; a 429/500 on a clipped attempt is
                // still a real backend failure.
                // Only a material reduction from the configured timeout is
                // budget clipping. Using `remainingNow < configured - 10`
                // classified every backend that started a few milliseconds
                // late (e.g. with concurrency 1) as clipped, so a hung backend
                // never reached the breaker and each search paid the full
                // timeout again. Keep the existing "slow peer consumed most of
                // the shared budget" case clipped, but not ordinary scheduling
                // drift.
                const budgetClipped = timedOut
                  && (variantBudgetMs < configuredTimeoutMs - 1000
                    || remainingNow < configuredTimeoutMs * 0.75);
                const reason = timedOut
                  ? budgetClipped
                    ? `backend "${id}" search budget exhausted after ${effectiveTimeoutMs}ms`
                    : `backend "${id}" timed out after ${effectiveTimeoutMs}ms`
                  : String(err instanceof Error ? err.message : err);
                const msg = sanitizeError(reason, 80);
                telemetry.push({ id, ok: false, ms: Date.now() - startedAtMs, error: msg });
                // A missing API key is a configuration state, not an outage:
                // publish it for /health but keep it out of the breaker.
                if (!budgetClipped) {
                  const credentialMissing = err instanceof WebError && err.code === "WEB_PROVIDER_CREDENTIAL_MISSING";
                  health.push({
                    id, ok: false, at: Date.now(), ms: Date.now() - startedAtMs, error: msg,
                    ...(credentialMissing ? { credentialMissing: true } : {}),
                    rateLimited: rateLimited(err), keylessRejected: keylessRejected(err), retryAfterMs: retryAfterMsFrom(err),
                  });
                }
                if (timedOut) {
                  const wrapped = new WebError(reason, "WEB_PROVIDER_ERROR", { cause: err instanceof Error ? err : undefined });
                  wrapped.timedOut = true;
                  throw wrapped;
                }
                throw err;
              },
            )
            .finally(() => { clearTimeout(timeoutId); guardCleanup(); });
        };

        const results = await Promise.allSettled(
          eligibleList.map(({ id, backend, beOpts }) => {
            const hooks = {
              recordRequest: (req) => recordBackendRequest(ctx, id, req),
              recordOutcome: (out) => recordBackendOutcome(ctx, id, out),
            };
            return limit(() => runBackend({ id, backend, beOpts, hooks }));
          }),
        );
        throwIfSearchAborted(signal);
        const fold = collectFanoutResults(results, eligibleList, signal, thorough);
        return { ...fold, telemetry, health };
      };

      // Fan out per variant (sequential — the limiter already parallelizes
      // backends within a variant), dedupe/rank each list, then fuse.
      const perVariant = [];
      const allTelemetry = [];
      const allFailures = [];
      const dedupStrategy = opts.dedupStrategy === "url+title" ? "url+title" : "url";
      // One search-wide budget: sequential variants must not multiply the
      // per-backend timeout into N × 24s (which also exceeds the host's 30s
      // tool deadline). Later variants get only the time still left.
      const searchBudgetMs = Math.max(1, Number(opts.backendTimeoutMs) || 24000);
      const searchDeadline = Date.now() + searchBudgetMs;
      let hardError = null;
      // Final outcome per backend across every variant. Success wins; otherwise
      // keep the latest failure and the most severe quota classification.
      const searchHealth = new Map();
      const planBackendIds = new Set(eligible.filter(({ backend }) => backend.handlesAllVariants === true).map(({ id }) => id));
      const facetSuccesses = variants.map(() => new Map());
      let planCoversFacets = false;
      let primaryPlanFailed = false;
      let variantsRun = 0;
      for (let variantIndex = 0; variantIndex < variants.length; variantIndex += 1) {
        const variantQuery = variants[variantIndex];
        const remaining = searchDeadline - Date.now();
        // Do not start a variant that cannot get a meaningful slice: its
        // "timeout" would be budget exhaustion, not a backend outage, and
        // would contradict a success from the same backend in variant 1.
        // A 2s budget must still run three fast facets because the floor is
        // 1s; variant 1 only needs 50ms so the 1s minimum survives a clock
        // tick, while later variants need the full floor.
        const minVariantBudgetMs = Math.min(Number(opts.backendTimeoutMs) || 24000, 1000);
        if (!shouldStartVariant(variantIndex, remaining, minVariantBudgetMs)) break;
        // Per-backend timeout is a contract, not a per-variant quota: while
        // the deadline allows, a variant gets the configured timeout; later
        // variants get whatever time is left, and the deadline bounds all. Dividing by the variant count made a
        // healthy 1s backend fail at 666ms under three variants.
        const share = Math.max(1, Math.min(remaining, Number(opts.backendTimeoutMs) || 24000));
        // Parallel can merge the derived facets into one request; give it the
        // plan on the primary variant and skip it for later variants. Other
        // backends must not opt into handlesAllVariants (they cannot merge
        // facets without changing semantics).
        const searchPlan = useMulti && variantIndex === 0
          ? { objective: effReq.query, queries: variants.slice(0, 3) }
          : undefined;
        // If the single planned call failed, later variants retry the
        // plan-capable backend per facet instead of silently losing it.
        const variantEligible = variantIndex === 0 || primaryPlanFailed
          ? eligible
          : eligible.filter(({ backend }) => backend.handlesAllVariants !== true);
        const variantReq = {
          ...effReq,
          query: variantQuery,
          maxResults: backendMaxResults,
          ...(searchPlan !== undefined ? { searchPlan } : {}),
          ...(coverage ? { deepCoverage: true } : {}),
          // SearXNG paging is opt-in and never combines with internal
          // multi-query (each variant already costs one request).
          pageLimit: coverage && !useMulti ? 2 : 1,
        };
        const fold = await fanoutVariant(variantReq, share, searchDeadline, variantEligible);
        for (const [id, contributes] of fold.successes) {
          const facet = facetSuccesses[variantIndex];
          facet.set(id, facet.get(id) || contributes);
          if (searchPlan && planBackendIds.has(id)) {
            for (let i = 1; i < searchPlan.queries.length; i++) facetSuccesses[i].set(id, contributes);
            planCoversFacets = searchPlan.queries.length === variants.length;
          }
        }
        if (variantIndex === 0 && useMulti) {
          // A hung plan backend will not recover under a smaller later share;
          // only fast failures fall back to per-facet retries.
          primaryPlanFailed = fold.failures.some(
            (failure) => planBackendIds.has(failure.id) && failure.err?.timedOut !== true,
          );
        }
        for (const outcome of fold.health) {
          const prev = searchHealth.get(outcome.id);
          if (prev === undefined || outcome.ok === true) {
            searchHealth.set(outcome.id, { ...outcome });
          } else if (prev.ok !== true) {
            searchHealth.set(outcome.id, {
              ...outcome,
              // A later non-credential failure in another variant must not
              // erase the missing-key diagnosis.
              credentialMissing: prev.credentialMissing === true || outcome.credentialMissing === true,
              rateLimited: prev.rateLimited === true || outcome.rateLimited === true,
              keylessRejected: prev.keylessRejected === true || outcome.keylessRejected === true,
              retryAfterMs: Math.max(prev.retryAfterMs ?? 0, outcome.retryAfterMs ?? 0) || undefined,
            });
          }
        }
        const started = variantStarted(fold.telemetry);
        if (fold.hardError !== null && hardError === null) hardError = fold.hardError;
        // Caller-cancellation check (hard abort fires before we yield results).
        if (signal?.aborted === true || fold.hardAborted) {
          throw searchAborted(signal);
        }
        if (!started) {
          // Every backend hit the deadline between admission and start; this
          // is budget exhaustion, not an attempted fan-out. Leave it to the
          // zero-variant guard / facet-skip note.
          continue;
        }
        variantsRun += 1;
        allTelemetry.push(...fold.telemetry);
        allFailures.push(...fold.failures);
        if (thorough) {
          // Keep each backend's filtered list for thorough fusion; the raw
          // lists, including empty ones, go to rankThorough at phase 4.
          perVariant.push({ query: variantQuery, lists: fold.lists, mergedContent: fold.mergedContent });
        } else {
          // PHASE 2 dedupe / PHASE 3 rerank (per variant list, pre-fusion).
          const deduped = dedupeSources(fold.collected, dedupStrategy);
          const ordered = opts.rerank === true ? rerankSources(deduped, variantQuery) : deduped;
          perVariant.push({ query: variantQuery, ordered, mergedContent: fold.mergedContent });
        }
      }

      if (variantsRun === 0) {
        recordHistory(history, request?.query, 0, 0, candidates.length);
        throw new WebError("unified search: search budget exhausted before any backend could run", "WEB_PROVIDER_ERROR");
      }
      // A successful plan call already carried every facet when the plan
      // covered all of them; later variants that had no remaining backends
      // must not be reported as "not run (search budget)" nor block caching.
      const variantsSkipped = planCoversFacets ? 0 : variants.length - variantsRun;
      const resultCoverage = cacheCoverage(facetSuccesses, candidates, searchHealth, cooled);
      const skippedNote = useMulti && variantsSkipped > 0
        ? ` · multiQuery: ${variantsSkipped}/${variants.length} facets not run (search budget)`
        : "";
      const facetNote = skippedNote + (resultCoverage === "full" ? "" : " · partial coverage");
      // Fold the breaker once per backend per search. `null` (breaker off) is
      // honoured by recordBackendHealth and never publishes a cooldown.
      for (const [id, outcome] of searchHealth) {
        recordBackendHealth(
          id,
          { ok: outcome.ok, at: outcome.at, ms: outcome.ms, count: outcome.count, error: outcome.error, credentialMissing: outcome.credentialMissing === true },
          breakerCfg,
          {
            rateLimited: outcome.rateLimited === true,
            keylessRejected: outcome.keylessRejected === true,
            retryAfterMs: outcome.retryAfterMs,
          },
        );
      }

      // Counted once: every history record below needs it, and the fan-out is
      // finished by this point so the array cannot grow further. History counts
      // unique backends, not attempts: multi-query fans one backend out once
      // per variant, so counting variants would report variants × backends.
      // One display segment per backend, not per variant: a multi-query
      // search otherwise repeats the same backend N times and can hide a
      // backend beyond the 12-slot cap while health/history show it once.
      const foldedTelemetry = [];
      const telemetryById = new Map();
      for (const t of allTelemetry) {
        const prev = telemetryById.get(t.id);
        if (prev === undefined) {
          const copy = { ...t };
          telemetryById.set(t.id, copy);
          foldedTelemetry.push(copy);
          continue;
        }
        if (prev.ok === true) continue; // a success already won; keep its latency
        if (t.ok === true) {
          prev.ok = true;
          prev.skipped = false;
          prev.count = Math.max(prev.count ?? 0, t.count ?? 0);
          prev.error = undefined;
          prev.ms = t.ms ?? 0;
        } else {
          prev.error = t.error;
          prev.ms = Math.max(prev.ms ?? 0, t.ms ?? 0);
        }
      }
      const okCount = foldedTelemetry.filter((t) => t.ok).length;
      const historyOk = new Set(allTelemetry.filter((t) => t.ok).map((t) => t.id)).size;
      const historyTotal = new Set(allTelemetry.map((t) => t.id)).size;

      // PHASE 4 fuse: thorough mode fuses raw per-backend lists and applies
      // coverage ranking on the uncut result; other tiers keep the historical
      // path. Multi-query mode fuses per-variant ranked lists with RRF (k=60);
      // single-query mode keeps the one list unchanged.
      // The original query keeps full weight and derived variants contribute
      // at half weight: presence in several narrow variants must not outrank a
      // page that answers the user's actual query (RRF is rank-only, so a
      // homepage repeated across sub-queries otherwise wins).
      let ordered;
      if (thorough) {
        ordered = rankThorough(
          perVariant.map((variant) => ({ query: variant.query, lists: variant.lists })),
          { query: effReq.query, maxResults, dedupStrategy },
        );
      } else {
        const orderedVariants = perVariant.filter((v) => v.ordered.length > 0);
        const fused = useMulti
          ? rrfFuse(orderedVariants.map((v) => v.ordered), {
              weights: orderedVariants.map((v) => (v.query === effReq.query ? 2 : 1)),
            }).fused
          : (orderedVariants[0]?.ordered ?? []);
        // rrfFuse canonicalizes URL keys, but `url+title` mirrors can still
        // enter through different URLs; run the same dedupe policy once after
        // fusion so the result cap is not spent on duplicate stories.
        ordered = useMulti ? dedupeSources(fused, dedupStrategy) : fused;
      }

      // If we got ANY sources, return them even if some backends failed.
      if (ordered.length > 0) {
        if (opts.intervention !== "official") ordered = deferAliases(ordered);
        const sources = finalizeSources(ordered.slice(0, maxResults));
        // 结果呈现头（Anthropic web-search / OpenAI grounding 官方指引）：
        // 置于结果块最前，要求逐条引用来源 URL、优先官方/一手与较新来源；
        // The result header is always prepended; the language follows the
        // query text (CJK selects the Chinese header).
        let outContent = perVariant.find((v) => v.mergedContent !== undefined)?.mergedContent;
        if (opts.resultHeader !== false && (sources.length > 0 || outContent !== undefined)) {
          const header = resultHeader(queryLanguage);
          outContent = outContent === undefined ? header : header + "\n\n" + outContent;
        }
        // Store the pre-telemetry core (sources + headered content) so a cache
        // hit reproduces the exact sources and the model-facing header.
        if (cacheKey && cache && variantsSkipped === 0 && resultCoverage !== "incomplete" && sources.length > 0) {
          cache.set(cacheKey, {
            sources, content: outContent,
            ...(resultCoverage === "full" ? {} : { coverage: resultCoverage }),
            truncated: maxResults === seamBound && ordered.length > maxResults,
            backendsOk: historyOk, backendsTotal: historyTotal,
          });
        }
        recordHistory(history, request?.query, sources.length, historyOk, historyTotal);
        if (opts.resultTelemetry !== false && (allTelemetry.length > 0 || cooled.size > 0)) {
          // Only backends that actually never ran get a cooldown note here.
          // fail-open puts non-quota cooled backends back into the fan-out, so
          // their failures already appear above; annotating them again would
          // print the same backend twice on one line.
          const ranIds = new Set(allTelemetry.map((t) => t.id));
          const cooledParts = [];
          for (const [cid, centry] of cooled) {
            if (ranIds.has(cid)) continue;
            // The note is anchored to fan-out time (the instant the cooldown
            // decision was made). If the window expires while a slow search is
            // still running, say so instead of claiming the backend is cooling.
            const ann = cooledAnnotation(centry, nowMs);
            if (ann) cooledParts.push(cid + " " + ann
              + (isCooled(centry, Date.now()) ? "" : " (expired during search)"));
          }
          // Multi-query fans every variant through every backend; cap the line
          // so the telemetry note cannot dwarf the results themselves.
          // Failure notes translate known classes into short user-facing
          // labels; the raw text remains the fallback, and a
          // backend that just crossed the breaker threshold is annotated as
          // cooled on this same line.
          const line = telemetryLine(foldedTelemetry, {
            cooledParts, facetNote, annotateCooled: true, annotateSkipped: true,
          });
          outContent = outContent === undefined ? line : outContent + "\n\n" + line;
        }
        return {
          sources,
          ...(outContent !== undefined ? { content: outContent } : {}),
          truncated: maxResults === seamBound && ordered.length > maxResults,
        };
      }

      // 零结果 ≠ 全部失败。所有后端成功但确实 0 条命中（冷僻查询/过滤后为空）时，
      // 必须正常返回空结果并保留已拿到的 mergedContent（如 Tavily 直答），不能落入
      // all-backends-failed（否则计数自相矛盾）。
      // `allFailures.length === 0` is not the only success shape: with three
      // enabled backends, one may fail while two succeed and return zero hits
      // (filtered-out/obscure query); throwing "all enabled backends failed (1)"
      // would contradict that two thirds of the fan-out succeeded.
      // A success is a success even when the merged list is empty.
      if (allFailures.length === 0 || okCount > 0) {
        let emptyContent = perVariant.find((v) => v.mergedContent !== undefined)?.mergedContent;
        if (opts.resultHeader !== false && emptyContent !== undefined) {
          const header = resultHeader(typeof request?.query === "string" && /[\u4e00-\u9fff]/.test(request.query) ? "zh" : "en");
          emptyContent = header + "\n\n" + emptyContent;
        }
        if (opts.resultTelemetry !== false && (allFailures.length > 0 || facetNote !== "")) {
          const line = telemetryLine(foldedTelemetry, { facetNote });
          emptyContent = emptyContent === undefined ? line : emptyContent + "\n\n" + line;
        }
        recordHistory(history, request?.query, 0, historyOk, historyTotal);
        // An empty result is never served from the cache (the read path
        // requires a non-empty sources array), so writing it only pays for a
        // full eviction scan and can push real entries out.
        return {
          sources: [],
          ...(emptyContent !== undefined ? { content: emptyContent } : {}),
          truncated: false,
        };
      }

      // All attempted backends failed - synthesize one meaningful error that
      // names each backend's own reason so the caller (model or user) can act.
      // A total outage must be visible in history: otherwise the newest entry
      // still shows the last success while health already records failures,
      // making failure-rate/availability statistics silently omit outages.
      // Reasons beyond MAX_FAILURE_DETAILS collapse into "+N more"; backends
      // that never ran (breaker cooldown) are named explicitly — without the
      // note "(N)" reads as "N enabled" when it means "N attempted".
      // allFailures holds one entry per attempt (multi-query fans out once per
      // variant); fold to one entry per backend before counting/reporting.
      const uniqueFailures = [...new Map(allFailures.map((f) => [f.id, f])).values()];
      const skippedIds = new Set(allTelemetry.filter((t) => t.skipped === true).map((t) => t.id));
      const attemptedFailures = uniqueFailures.filter((f) => !skippedIds.has(f.id));
      const detail = uniqueFailures.slice(0, MAX_FAILURE_DETAILS)
        .map((f) => f.id + ": " + sanitizeError(f.err instanceof Error ? f.err.message : f.err, 120))
        .join("; ") + (uniqueFailures.length > MAX_FAILURE_DETAILS ? `; +${uniqueFailures.length - MAX_FAILURE_DETAILS} more` : "");
      const allKeyMissing =
        uniqueFailures.length > 0 &&
        uniqueFailures.every((f) => f.err instanceof WebError && f.err.code === "WEB_PROVIDER_CREDENTIAL_MISSING");
      const hint = allKeyMissing
        ? " (every enabled backend is missing its API key - add keys in Settings > Web Search, or enable a keyless backend)"
        : "";
      // A total outage must be visible in history: otherwise the newest entry
      // still shows the last success while health already records failures,
      // making failure-rate/availability statistics silently omit outages.
      recordHistory(history, request?.query, 0, historyOk, historyTotal);
      // Anchor the note to the fan-out instant: recomputing at render time would
      // claim "expired" for a backend that was genuinely cooling when skipped.
      // fail-open re-runs non-quota cooled backends, so only those that were
      // genuinely skipped belong in this note; naming a backend that just ran
      // reads as "skipped" and "failed" in the same sentence.
      const skippedOnly = [...cooled].filter(([cid]) => !allTelemetry.some((t) => t.id === cid));
      const cooledNote = skippedOnly.length > 0
        ? " (cooled-skipped: " + skippedOnly.map(([cid, centry]) => cid + " " + (cooledAnnotation(centry, nowMs) || "⏸cooled")).join(", ") + ")"
        : "";
      throw new WebError(
        (skippedIds.size > 0
          ? `unified search: all attempted backends failed (${attemptedFailures.length} of ${candidates.length} enabled; ${skippedIds.size} skipped for budget) - ${detail}`
          : `unified search: all attempted backends failed (${uniqueFailures.length} of ${candidates.length} enabled) - ${detail}`) + cooledNote + hint,
        "WEB_PROVIDER_ERROR",
        {
          // The cause message can embed an upstream body that echoes a key;
          // redact it just like the top-level detail.
          cause: hardError instanceof Error ? new Error(sanitizeError(hardError.message, 160)) : undefined,
        },
      );
    },
  };
}

export default { createUnifiedSearchProvider, PROVIDER_ID };
