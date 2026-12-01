export * as ClientTlsOutbound from "./outbound.js"

import type { LayerNodePlatform } from "@opencode/util/effect/app-node-platform"
import { Effect, Option, type Scope } from "effect"
import { FetchHttpClient, HttpClient, HttpClientError, HttpClientRequest } from "effect/http"
import { ClientTlsEndpoint } from "./endpoint.js"

/** Allocates at most one dispatcher per approved origin for the caller's scope. */
export const select = Effect.fnUntraced(function* () {
  const profiles = Option.getOrUndefined(yield* Effect.serviceOption(ClientTlsEndpoint.Service))
  const run = Effect.runPromiseWith(yield* Effect.context<Scope.Scope>())
  const senders = new Map<string, Promise<LayerNodePlatform.Fetch | undefined>>()
  return (url: URL): Promise<LayerNodePlatform.Fetch | undefined> => {
    if (!profiles) return Promise.resolve(undefined)
    const existing = senders.get(url.origin)
    if (existing) return existing
    const pending = run(
      profiles
        .resolveOutbound(url)
        .pipe(Effect.flatMap((profile) => (profile ? ClientTlsEndpoint.fetch(profile) : Effect.undefined))),
    )
      .then((sender) => {
        if (!sender) senders.delete(url.origin)
        return sender
      })
      .catch((cause: unknown) => {
        senders.delete(url.origin)
        throw cause
      })
    senders.set(url.origin, pending)
    return pending
  }
})

/** Applies operator TLS bindings only to this integration's HTTP requests. */
export const httpClient = Effect.fnUntraced(function* (
  http: HttpClient.HttpClient,
  selection?: Effect.Success<ReturnType<typeof select>>,
) {
  const choose = selection ?? (yield* select())
  return HttpClient.transform(http, (effect, request) =>
    Effect.gen(function* () {
      const url = Option.getOrUndefined(HttpClientRequest.toUrl(request))
      if (!url) return yield* effect
      const sender = yield* Effect.tryPromise({
        try: () => choose(url),
        catch: (cause) =>
          new HttpClientError.HttpClientError({ reason: new HttpClientError.TransportError({ request, cause }) }),
      })
      if (!sender) return yield* effect
      return yield* HttpClient.execute(request).pipe(
        Effect.provide(FetchHttpClient.layer),
        // The FetchHttpClient consumes the function only. Bun's preconnect would not carry the client profile.
        Effect.provideService(FetchHttpClient.Fetch, sender as typeof globalThis.fetch),
      )
    }),
  )
})
