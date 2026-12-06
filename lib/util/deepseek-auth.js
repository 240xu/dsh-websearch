/**
 * DeepSeek request authorization for the DeepSeek web APIs.
 *
 * The host publishes `ctx.deepseekAuth`, which orders the two credential kinds a
 * DeepSeek API accepts — the signed-in account and an API key — and releases the
 * headers of the first kind that has one. Using it is what lets an operator who
 * only signed in (no key stored anywhere) reach these endpoints at all; without
 * it the plugin can only read `DEEPSEEK_API_KEY`, which is why the official
 * account path was unreachable before.
 *
 * Two failure shapes must stay distinct:
 *
 * - the service is absent or refuses to answer for this plugin fiber (service
 *   isolation). That is a fault about the *caller*, not a verdict about the
 *   request, so it falls back to the API key rather than failing the search;
 * - the service answers and no kind has a credential. That is a real
 *   "not configured" and must surface as such.
 *
 * @module lib/util/deepseek-auth
 */

import { WebError } from "@deepseek-ai/dsh-web";
import { credentialRef } from "@deepseek-ai/dsh-credentials";
import { launchEnvironmentOf } from "@deepseek-ai/dsh-launch-environment";

/** Official DeepSeek web API base, including its `/v1/tools` prefix. */
export const DEEPSEEK_WEB_API_BASE = "https://api.deepseek.com/v1/tools";

/** Consumer name the host's diagnostics attribute an unusable key to. */
const CONSUMER = "dsh-websearch";

/** Read the DeepSeek auth service, tolerating a host that does not publish it. */
function authService(ctx) {
  try {
    const service = typeof ctx?.get === "function" ? ctx.get("deepseekAuth") : undefined;
    return service !== undefined && service !== null && typeof service.authorize === "function" ? service : undefined;
  } catch {
    // Service isolation reports "cannot get property … without inject" for a
    // fiber that did not declare it. That is our wiring, not the request.
    return undefined;
  }
}

/**
 * True when the failure is a Cordis service isolation, not a verdict about the
 * request: the calling fiber lacks an `inject` and Cordis refused the lookup.
 * That is our wiring and stays a fallback to the key; anything else the host
 * answered (an invalid key, an unresolved connection, a store failure, an
 * abort) is the host's judgment and must reach the caller.
 * @param {unknown} error
 * @returns {boolean}
 */
function isServiceIsolation(error) {
  return error instanceof Error && /without inject|inactive context/i.test(error.message);
}

/**
 * Resolve the API key the way every other backend in this plugin does: the
 * credentials service first, then the launching environment.
 * @param {object} ctx
 * @param {string} ref - environment-style credential reference.
 * @returns {Promise<string|undefined>}
 */
async function resolveKeyFromStores(ctx, ref) {
  try {
    const credentials = ctx?.get?.("credentials");
    if (credentials !== undefined) {
      const resolved = await credentials.resolve(credentialRef(ref));
      if (typeof resolved?.value === "string" && resolved.value !== "") return resolved.value;
    }
  } catch {
    // Fall through to the environment; a store failure must not disable search.
  }
  try {
    const ambient = launchEnvironmentOf(ctx).get(ref);
    return ambient !== undefined && ambient.value.length > 0 ? ambient.value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Authorize one DeepSeek web request.
 *
 * @param {object} ctx - plugin context.
 * @param {{
 *   url: string,
 *   apiKeyEnv?: string,
 *   signal?: AbortSignal,
 *   route?: string,
 * }} request
 *   `url` is the exact destination; `apiKeyEnv` names the fallback credential
 *   reference.
 * @returns {Promise<
 *   { endpoint: string, headers: Record<string,string>, kind: "account"|"api-key", reject?: Function, revoked?: AbortSignal } |
 *   { missing: true, message: string } |
 *   undefined
 * >}
 *   `undefined` means "no DeepSeek authorization is available at all" — the
 *   caller decides whether that is an error for its own capability.
 */
export async function authorizeDeepSeek(ctx, request) {
  const endpoint = typeof request?.url === "string" && request.url.trim() !== ""
    ? request.url.trim()
    : `${DEEPSEEK_WEB_API_BASE}/search`;
  const service = authService(ctx);

  if (service !== undefined) {
    let authorization;
    try {
      authorization = await service.authorize({
        consumer: CONSUMER,
        accepts: ["account", "api-key"],
        billing: "auto",
        ...(typeof request?.route === "string" ? { route: request.route } : {}),
        destination: { url: endpoint },
      }, request?.signal);
    } catch (error) {
      if (!isServiceIsolation(error)) throw error;
      // A service we cannot reach from this fiber is a fault about the caller,
      // not a rejection of the request: fall back to the key.
      authorization = undefined;
    }
    if (authorization !== undefined && authorization !== null
      && typeof authorization.endpoint === "string"
      && authorization.headers !== null && typeof authorization.headers === "object") {
      return {
        endpoint: authorization.endpoint,
        headers: { ...authorization.headers },
        kind: authorization.kind === "account" ? "account" : "api-key",
        ...(typeof authorization.reject === "function" ? { reject: authorization.reject } : {}),
        // The host withdraws an account credential on sign-out. Each request
        // authenticated with this authorization must end when that fires, so
        // the consumer needs the signal, not just the headers.
        ...(typeof authorization.revoked?.aborted === "boolean" ? { revoked: authorization.revoked } : {}),
      };
    }
  }

  const ref = typeof request?.apiKeyEnv === "string" && request.apiKeyEnv.trim() !== ""
    ? request.apiKeyEnv.trim()
    : "DEEPSEEK_API_KEY";
  const apiKey = await resolveKeyFromStores(ctx, ref);
  if (typeof apiKey === "string" && apiKey !== "") {
    return { endpoint, headers: { authorization: `Bearer ${apiKey}` }, kind: "api-key" };
  }
  return {
    missing: true,
    message: `DeepSeek web access has no credential: sign in to a DeepSeek account, store ${ref} through the credentials service, or export it in the launching environment`,
  };
}

/**
 * Build the error a missing DeepSeek credential produces.
 * @param {string} subject - capability name used in the message.
 * @param {string} message - the `missing` message from {@link authorizeDeepSeek}.
 * @returns {WebError}
 */
export function deepseekCredentialMissing(subject, message) {
  return new WebError(`${subject}: ${message}`, "WEB_PROVIDER_CREDENTIAL_MISSING");
}
