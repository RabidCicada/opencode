export * as ClientTlsEndpoint from "./endpoint.js"

import { ClientTls } from "#client-tls"
import { makeGlobalNode } from "@opencode/util/effect/app-node"
import type { LayerNodePlatform } from "@opencode/util/effect/app-node-platform"
import { Hash } from "@opencode/util/hash"
import { TlsConfig } from "@opencode/util/tls-config"
import { Context, Effect, Layer, Redacted } from "effect"
import { ErrorSummary } from "../../util/error-summary.js"
import type { EndpointTls } from "./client-tls.js"

const material = Symbol("TLS material")

export interface Resolved {
  readonly origin: string
  readonly fingerprint: string
  readonly [material]: Redacted.Redacted<EndpointTls>
}

interface Interface {
  readonly resolve: (name: string, url: URL) => Effect.Effect<Resolved | undefined, Error>
  readonly resolveOutbound: (url: URL) => Effect.Effect<Resolved | undefined, Error>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/ClientTlsEndpoint") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    // The launch environment owns this file. It is outside merged project, plugin, and remote config.
    const manifest = yield* Effect.tryPromise({ try: () => TlsConfig.load(), catch: manifestError }).pipe(Effect.result)

    return Service.of({
      resolve: Effect.fnUntraced(function* (name, url) {
        const config = yield* Effect.fromResult(manifest)
        const bindings = config?.manifest.mcp
        if (!config || !bindings || !Object.hasOwn(bindings, name)) return undefined
        const binding = bindings[name]
        const approved = URL.parse(binding.url)
        if (!approved || approved.protocol !== "https:" || approved.username || approved.password || approved.hash)
          return yield* Effect.fail(
            new Error("The MCP TLS binding requires an HTTPS URL without credentials or a fragment."),
          )
        if (url.href !== approved.href)
          return yield* Effect.fail(new Error("The MCP server URL does not match its approved TLS binding."))
        const tls = yield* Effect.tryPromise({
          try: () => TlsConfig.profile(config, binding.profile, "MCP TLS"),
          catch: manifestError,
        })
        return resolved(approved.origin, tls)
      }),
      resolveOutbound: Effect.fnUntraced(function* (url) {
        const config = yield* Effect.fromResult(manifest)
        const profile = yield* Effect.tryPromise({ try: () => TlsConfig.outbound(config, url), catch: manifestError })
        return profile ? resolved(profile.origin, profile.tls) : undefined
      }),
    })
  }),
)

export const node = makeGlobalNode({ service: Service, layer, deps: [] })

export const fetch = Effect.fnUntraced(function* (profile: Resolved) {
  const sender = yield* Effect.acquireRelease(
    Effect.try({
      try: () => ClientTls.endpointSender(Redacted.value(profile[material])),
      catch: () => new Error("Could not initialize the MCP TLS profile."),
    }),
    (sender) => (sender?.close ? Effect.tryPromise(sender.close).pipe(Effect.ignore) : Effect.void),
  )
  if (!sender) return yield* Effect.fail(new Error("MCP TLS client certificates are unsupported on this runtime."))

  const send: LayerNodePlatform.Fetch = async (input, init) => {
    const target = URL.parse(input instanceof Request ? input.url : String(input))
    if (
      !target ||
      target.protocol !== "https:" ||
      target.origin !== profile.origin ||
      target.username ||
      target.password
    )
      throw new Error("The MCP request is outside the approved TLS origin.")
    const response = await sender
      .fetch(input, { ...init, ...sender.init, redirect: "manual" })
      .catch((error: unknown) => {
        if (init?.signal?.aborted || (input instanceof Request && input.signal.aborted)) {
          throw new DOMException("The request was aborted", "AbortError")
        }
        const codes = ErrorSummary.from(error).map((entry) => entry.code)
        if (codes.some((code) => typeof code === "string" && serverCertificateError.test(code)))
          throw new Error("OpenCode could not verify the MCP server certificate.")
        const message = "Could not connect to the MCP server with the configured TLS profile."
        const transient = codes.find((code) => typeof code === "string" && transientNetworkErrors.has(code))
        // Keep the MCP client's normal retry behavior without propagating runtime error messages or causes.
        if (transient) throw Object.assign(new TypeError(message), { code: transient })
        throw new Error(message)
      })
    if (redirects.has(response.status)) {
      void response.body?.cancel().catch(() => {})
      throw new Error("The MCP server redirected a request using a TLS client certificate.")
    }
    return response
  }
  return send
})

const redirects = new Set([301, 302, 303, 307, 308])
const serverCertificateError =
  /CERT_ALTNAME_INVALID|CERT_HAS_EXPIRED|CERT_NOT_YET_VALID|SELF_SIGNED_CERT|UNABLE_TO_(?:GET_ISSUER_CERT|VERIFY_LEAF_SIGNATURE)/
const transientNetworkErrors = new Set([
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ECONNRESET",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EPIPE",
  "ETIMEDOUT",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
])

function resolved(origin: string, tls: EndpointTls): Resolved {
  return { origin, fingerprint: Hash.sha256(JSON.stringify([tls.cert, tls.ca])), [material]: Redacted.make(tls) }
}

function manifestError(error: unknown) {
  return error instanceof Error ? error : new Error("Could not resolve the configured TLS profile.")
}
