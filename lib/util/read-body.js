/**
 * Bounded request-body reader for the plugin's JSON POST routes.
 *
 * Invoked only after the host admission fence has accepted the request. A
 * client that sends headers and stalls mid-body must not hold the handler
 * until the server-level request timeout, and an oversized body must drain so
 * the 413 response stays reachable on a keep-alive connection.
 *
 * @module lib/util/read-body
 */

const DEFAULT_MAX_BYTES = 64 * 1024;
const DEFAULT_TIMEOUT_MS = 10_000;

/**
 * Read a request body as UTF-8 with a byte cap and a read deadline.
 *
 * Rejects with `error.status = 413` when the body exceeds `maxBytes`, and
 * `error.status = 408` when it does not finish within `timeoutMs`. Both
 * failures drain the unread body; every settlement removes the listeners and
 * clears the timer, so a late event or timer cannot settle twice.
 *
 * @param {import("node:http").IncomingMessage} req - incoming request stream.
 * @param {{ maxBytes?: number, timeoutMs?: number }} [options]
 * @returns {Promise<string>} the UTF-8 body.
 */
export function readRequestBody(req, { maxBytes = DEFAULT_MAX_BYTES, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    let timer;

    const cleanup = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      req.removeListener("data", onData);
      req.removeListener("end", onEnd);
      req.removeListener("error", onError);
    };
    const finish = (settle, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      settle(value);
    };

    const onData = (chunk) => {
      if (settled) return;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buffer.length;
      if (size > maxBytes) {
        const oversize = new Error("request body too large");
        oversize.status = 413;
        finish(reject, oversize);
        req.resume?.();
        return;
      }
      chunks.push(buffer);
    };
    const onEnd = () => finish(resolve, Buffer.concat(chunks).toString("utf8"));
    const onError = (error) => finish(reject, error);
    const onTimeout = () => {
      if (settled) return;
      const timeout = new Error("request body timeout");
      timeout.status = 408;
      finish(reject, timeout);
      req.resume?.();
    };

    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
    timer = setTimeout(onTimeout, timeoutMs);
  });
}
