// ark.js — 火山方舟 (Volcengine Ark) backend (key-gated).
//
// Ark's Responses API speaks the same subset openai.js implements: POST
// {baseURL}/responses with the server-side `tools: [{ type: "web_search" }]`
// tool, and an `output[]` array whose `message` items carry `url_citation`
// annotations on their `output_text` blocks. This backend reuses that
// transport and parser rather than growing a second copy, and pins only Ark's
// endpoint/model defaults so an Ark key can never be sent to the shared
// transport's OpenAI fallback.
//
// Platform keys use `.../api/v3`; Agent Plan keys use `.../api/plan/v3`
// (point `arkBaseURL` there). The defaults below mirror DEFAULT_BASE_URLS.ark
// and DEFAULT_MODELS.ark in lib/index.js.

import { openaiBackend } from "./openai.js";

const ARK_DEFAULT_BASE_URL = "https://ark.cn-beijing.volces.com/api/v3";
const ARK_DEFAULT_MODEL = "doubao-seed-2.1-pro";

/**
 * Fill Ark's endpoint/model defaults before delegating. The shared transport
 * defaults an absent baseURL to OpenAI; filling it here keeps an Ark key on
 * Ark's endpoint even for callers that bypass resolveOptions().
 *
 * @param {object|undefined} options - { apiKey, baseURL?, model? }
 * @returns {object} options with baseURL/model defaults applied.
 */
function withArkDefaults(options) {
  return {
    ...options,
    baseURL: options?.baseURL || ARK_DEFAULT_BASE_URL,
    model: options?.model || ARK_DEFAULT_MODEL,
  };
}

export const arkBackend = {
  id: "ark",
  requiresCredential: true,

  /**
   * options: { apiKey, baseURL?, model? }
   */
  available(options) {
    return openaiBackend.available(withArkDefaults(options));
  },

  /**
   * @param {WebSearchRequest} request
   * @param {AbortSignal} signal
   * @param {object} options   { apiKey, baseURL?, model? }
   * @param {{ recordRequest?: Function, recordOutcome?: Function }} [hooks]
   * @returns {Promise<WebSearchResult>}
   */
  async search(request, signal, options, hooks = {}) {
    return openaiBackend.search(request, signal, withArkDefaults(options), hooks);
  },
};

export default arkBackend;
