/**
 * Request trust fence for the plugin's HTTP surface.
 *
 * The plugin registers a prefix *longer* than the kernel's `/api`, and on Hosts
 * older than dsh 0.2.3 webServer dispatch is longest-prefix-wins — so these
 * routes run before the connection service's own admission check and would
 * otherwise answer any loopback caller. This module is the fallback for those
 * compositions; on 0.2.3 the Host's `webserver/authorize` waterfall already
 * covers plugin routes.
 *
 * Two layers, tried in order:
 *
 * 1. the composition's own `connection` service when present — the exact
 *    admission decision the kernel applies to its `/api` routes (trust fence
 *    plus browser-auth cookie), so the plugin is never weaker than the app.
 *    The routes read it per request (`getConnection()`), so a service published
 *    after plugins load is still honoured;
 * 2. a structural replica of that fence for compositions without the service:
 *    loopback host only, no cross-site fetches, and an `Origin`/`Referer` that
 *    matches the `Host` authority whenever the client supplies one, with a
 *    narrow exception for the desktop's dsh-app://app relay Referer.
 *
 * A Host service that throws yields no verdict: the fault is about the caller
 * (service isolation) rather than the request, and such a Host gates these
 * routes itself. A service that answers with a shape this module cannot read is
 * still a rejection — an unknown answer must never be read as an allow.
 *
 * @module lib/trust.js
 */

/** Hostnames a same-machine caller can legitimately use. */
const LOOPBACK_NAMES = new Set(['127.0.0.1', '[::1]', '::1', 'localhost'])

/**
 * Is this address one a same-machine caller can reach — i.e. may the forward
 * listener bind it? The lanes are keyed to this machine's egress and priced
 * against whoever shares it, so binding a routable interface would hand the
 * quota to the whole subnet on the strength of a string in a settings file.
 */
export function isLoopbackHost(value) {
  const text = String(value ?? '').trim()
  // A bare IPv6 literal ("::1") is not a URL authority: WHATWG URL requires
  // brackets, so `authorityOf` rejects it. Accept the loopback names directly.
  const bracketed = text.startsWith('[') ? text.slice(1, text.indexOf(']') === -1 ? undefined : text.indexOf(']')) : undefined
  const hasManyColons = (text.match(/:/g)?.length ?? 0) > 1
  const host = (bracketed ?? (hasManyColons ? text : text.replace(/:\d+$/, ''))).toLowerCase()
  if (LOOPBACK_NAMES.has(host)) return true
  const authority = authorityOf(text, 'http')
  return authority !== null && LOOPBACK_NAMES.has(authority.hostname)
}

/**
 * Decide one request. Returns an HTTP status to reject with, or `undefined` to
 * let the handler run.
 *
 * @param {import('node:http').IncomingMessage} req
 * @param {object|undefined} connection - the harness `connection` service, when the composition mounts one
 * @param {(decision: {status: number, source: string, reason: string}) => void} [onRejection]
 *   fixed diagnostic fields only; never request headers or error text
 * @returns {number|undefined}
 */
export function rejectionFor(req, connection, onRejection) {
  let decision
  try {
    // Hosts before dsh 0.1.7 publish the same decision under the older name
    // `requestRejection` (issue #89): `admit` is undefined there, and the
    // service *exists*, so an empty read must fall through to that method —
    // treating it as a fault turned every request into 503 admission
    // unavailable. The return value is a bare status on that spelling and an
    // `{rejection}` envelope on `admit`.
    const admit = connection?.admit
    if (typeof admit === 'function') {
      const admission = admit.call(connection, req)
      // The Host's `admit` admits by returning an object with no `rejection`
      // (`{ peer }`), and rejects with `{ rejection: status }`; hosts before 0.1.7
      // return the bare status. Anything else is a service fault, and a fault must
      // not read as an allow.
      if (admission === undefined) return undefined
      let status = typeof admission === 'number' ? admission : undefined
      if (typeof admission === 'object' && admission !== null && 'rejection' in admission) {
        status = admission.rejection
      }
      if (status === undefined) {
        // `{ peer }` is the Host's allow. It is authoritative: the Host applied
        // its own trust fence *and* the browser-auth cookie, so re-deriving an
        // answer from the structural replica would be weaker and would reject a
        // `--trusted-host` deployment the Host just admitted (measured: the
        // replica answers 403 for any Host that is not loopback).
        if (typeof admission === 'object' && admission !== null) return undefined
        decision = { status: 503, source: 'connection', reason: 'admission-shape' }
      } else if (typeof status !== 'number' || !Number.isInteger(status)) {
        decision = { status: 503, source: 'connection', reason: 'admission-shape' }
      } else {
        decision = { status, source: 'connection', reason: 'host-rejected' }
      }
    } else {
      const reject = connection?.requestRejection
      if (typeof reject === 'function') {
        const status = reject.call(connection, req)
        if (status === undefined) return undefined
        decision = { status, source: 'connection', reason: 'host-rejected' }
      }
    }
  } catch {
    // A Host that publishes `connection` also gates these routes in its own
    // `webserver/authorize` waterfall: on dsh 0.2.3 an untrusted Host is answered
    // `403 forbidden` and a trusted Host without the browser-auth cookie `401
    // unauthorized`, both before this handler runs. The call can still throw for
    // a reason that is about the caller, not the request: 0.2.3's service
    // isolation reads `connection.authentication` under the requesting fiber, so
    // a plugin whose `inject` omits it gets `cannot get property
    // connection.authentication without inject`. Answering 503 on that fault
    // made every guarded route unusable on such a Host. A fault yields no
    // verdict from this fence, so the Host's gate stays the authority; the
    // structural replica below must not run either, because it demands a
    // loopback Host and would reject the `--trusted-host` deployment the Host
    // just admitted.
    return undefined
  }
  if (decision === undefined) {
    const reason = structuralReason(req)
    if (reason === undefined) return undefined
    decision = { status: 403, source: 'structural', reason }
  }
  try {
    onRejection?.(decision)
  } catch {
    // Diagnostics are observational; a logger cannot change the HTTP decision.
  }
  return decision.status
}

/**
 * The replica fence. Same shape as the kernel's `isTrustedApiRequest`: DNS
 * rebinding defence via the Host header, cross-site fetch refusal, and an
 * Origin/Referer authority match.
 */
export function structuralRejection(req) {
  return structuralReason(req) === undefined ? undefined : 403
}

/** The response body every guarded route returns for a rejection. Fixed
 * strings only: the rejection code is a number, never caller-supplied text. */
export function rejectionBody(code) {
  return { ok: false, error: code === 503 ? 'admission unavailable' : 'untrusted request' }
}

/** Return a fixed reason without exposing caller-supplied strings. */
function structuralReason(req) {
  const host = authorityOf(req.headers.host, 'http')
  if (host === null || !LOOPBACK_NAMES.has(host.hostname)) return 'host-not-loopback'
  const site = String(req.headers['sec-fetch-site'] ?? '').toLowerCase()
  if (site === 'cross-site') return 'cross-site'
  for (const header of ['origin', 'referer']) {
    const raw = req.headers[header]
    if (raw === undefined || raw === '') continue
    // A header we cannot read as one string is not "absent": duplicate values
    // surface as arrays through some adapters, and skipping them would let the
    // request through with no origin check at all.
    if (typeof raw !== 'string') return `${header}-invalid`
    if (raw.trim() === '') continue
    if (header === 'referer' && isDesktopRelayReferer(raw)) {
      // Desktop forwardWebRequest strips both browser markers before relaying
      // to HTTP loopback, but retains this Referer. It is not an Origin grant
      // and never overrides a mounted Host's authentication decision.
      if (req.headers.origin !== undefined || req.headers['sec-fetch-site'] !== undefined) return 'desktop-relay-markers'
      continue
    }
    const authority = authorityOf(raw.trim())
    if (authority === null) return `${header}-invalid`
    // The web server speaks plain http on a loopback bind, so an Origin that
    // claims https — or any other scheme — is not this page.
    if (authority.scheme !== host.scheme || authority.hostname !== host.hostname || authority.port !== host.port) return `${header}-mismatch`
  }
  return undefined
}

/** Only the owned application page, never arbitrary custom-protocol pages. */
function isDesktopRelayReferer(value) {
  try {
    const url = new URL(value)
    return url.protocol === 'dsh-app:' && url.hostname === 'app' && url.port === ''
      && url.username === '' && url.password === ''
  } catch {
    return false
  }
}

/** Split a Host/Origin/Referer value into {scheme, hostname, port}, defaulting the port. */
function authorityOf(value, defaultScheme) {
  if (typeof value !== 'string' || value.trim() === '') return null
  let url
  try {
    url = new URL(value.includes('://') ? value.trim() : `${defaultScheme ?? 'http'}://${value.trim()}`)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  const port = url.port === '' ? (url.protocol === 'https:' ? '443' : '80') : url.port
  return { scheme: url.protocol.replace(':', ''), hostname: url.hostname.toLowerCase(), port }
}
