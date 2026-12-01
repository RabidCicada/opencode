import type { EndpointSender, EndpointTls, Sender, Tls } from "./client-tls.js"

// Bun's fetch takes the client certificate per request.
export function sender(tls: Tls): Sender | undefined {
  return { fetch: globalThis.fetch, init: { tls } }
}

export function endpointSender(tls: EndpointTls): EndpointSender | undefined {
  return { fetch: globalThis.fetch, init: { proxy: false, tls: { ...tls, rejectUnauthorized: true } } }
}

export * as ClientTls from "./client-tls.bun.js"
