import type { ClientTransport, ResolveTransport } from "@opencode/client"
import { TlsConfig } from "@opencode/util/tls-config"

/** A CLI invocation reuses its connection pool and TLS identity across probes, SSE and commands. */
export function makeBackendTransportResolver(file?: string): ResolveTransport {
  let config: ReturnType<typeof TlsConfig.load> | undefined
  const transports = new Map<string, ReturnType<ResolveTransport>>()
  return async (endpoint) => {
    const url = new URL(endpoint)
    if (url.protocol !== "https:") return
    const existing = transports.get(url.href)
    if (existing) return existing
    const selected = (config ??= TlsConfig.load(file))
      .then((loaded) => TlsConfig.backend(loaded, url))
      .then((profile) => (profile ? make(profile) : undefined))
    transports.set(url.href, selected)
    return selected
  }
}

async function make(profile: NonNullable<Awaited<ReturnType<typeof TlsConfig.backend>>>): Promise<ClientTransport> {
  const tls = { ...profile.tls, rejectUnauthorized: true }
  // The pinned Bun implements ws TLS options and rejects upgrade redirects unless requested.
  const { WebSocket } = await import("@effect/platform-node/NodeWS")
  const send = process.versions.bun
    ? (input: URL | Request | string, init?: RequestInit) =>
        fetch(input, { ...init, tls, timeout: false, proxy: false } as BunFetchRequestInit)
    : await native(tls)
  const request = async (input: URL | Request | string, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input)
    if (url.protocol !== "https:" || url.origin !== profile.origin || url.username || url.password)
      throw new Error("The OpenCode request is outside the approved TLS backend origin.")
    return send(input, { ...init, redirect: "error" }).catch(() => {
      const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined)
      if (signal?.aborted) throw signal.reason
      // Keep raw runtime messages out of connection errors because they can include request details.
      throw new Error("Could not connect over TLS. Check the backend address, client certificate, and server CA.")
    })
  }
  return {
    // SAFETY: clients use the WHATWG fetch call signature, not Bun's additional statics.
    fetch: request as typeof globalThis.fetch,
    openSocket(url, headers) {
      if (url.protocol !== "wss:" || `https://${url.host}` !== profile.origin || url.username || url.password)
        throw new Error("The OpenCode socket is outside the approved TLS backend origin.")
      const socket = new WebSocket(url, { ...tls, headers, followRedirects: false })
      // SAFETY: consumers use the WebSocket event and binary data interfaces implemented by ws.
      return socket as unknown as globalThis.WebSocket
    },
  }
}

async function native(tls: NonNullable<Awaited<ReturnType<typeof TlsConfig.backend>>>["tls"]) {
  // Use npm undici's fetch with its own dispatcher. Node's built-in fetch has a separate dispatcher ABI.
  const { Agent, fetch } = await import("undici/index.js")
  const dispatcher = new Agent({ connect: { ...tls, rejectUnauthorized: true } })
  // SAFETY: this adapter passes URLs and ordinary request options to fetch and returns a WHATWG Response.
  const send = fetch as unknown as typeof globalThis.fetch
  return (input: URL | Request | string, init?: RequestInit) => {
    if (!(input instanceof Request)) return send(input, { ...init, dispatcher } as RequestInit)
    // npm undici cannot accept a Request branded by Node's builtin fetch.
    const request = new Request(input, init)
    const options = {
      method: request.method,
      headers: request.headers,
      body: request.body,
      cache: request.cache,
      credentials: request.credentials,
      integrity: request.integrity,
      keepalive: request.keepalive,
      mode: request.mode,
      redirect: request.redirect,
      referrer: request.referrer,
      referrerPolicy: request.referrerPolicy,
      signal: request.signal,
      dispatcher,
      duplex: "half",
    }
    return send(request.url, options)
  }
}
