export * as OpenCode from "./client.js"

import { Cause, Context, Effect, Stream } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import { SharedEvents } from "../shared-events.js"
import { ClientError, OpenCode } from "./generated/index.js"
import type { EventSubscribeInput } from "./api.js"
import { RpcClientRuntime } from "./rpc.js"
import type { RpcCallOptions } from "../promise/rpc.js"
import type { ClientTransport } from "../transport.js"

type EventType = NonNullable<EventSubscribeInput["types"]>[number]

const CurrentHeaders = Context.Reference<RpcCallOptions["headers"]>("@opencode/client/effect/rpc/headers", {
  defaultValue: () => undefined,
})

export const make = Effect.fn("OpenCode.make")(function* (options?: {
  readonly baseUrl?: URL | string
  readonly headers?: HeadersInit
  readonly transport?: ClientTransport
}) {
  const fetch = options?.transport?.fetch
  const httpClient = fetch
    ? HttpClient.transformResponse(
        yield* HttpClient.HttpClient.pipe(Effect.provide(FetchHttpClient.layer)),
        Effect.provideService(FetchHttpClient.Fetch, fetch),
      )
    : yield* HttpClient.HttpClient
  const raw = yield* OpenCode.make(options).pipe(
    Effect.provideService(
      HttpClient.HttpClient,
      HttpClient.mapRequestEffect(httpClient, (request) =>
        Effect.map(CurrentHeaders, (headers) => {
          const base = options?.headers ? HttpClientRequest.setHeaders(request, new Headers(options.headers)) : request
          return headers ? HttpClientRequest.setHeaders(base, new Headers(headers)) : base
        }),
      ),
    ),
  )
  const context = yield* Effect.context()
  const native = raw.event.subscribe()
  // Async iterators throw a squashed cause; retain the native typed failures and defects intact.
  class EventFailure {
    constructor(readonly cause: Cause.Cause<Stream.Error<typeof native>>) {}
  }
  const shared = SharedEvents.make((signal) =>
    Stream.toAsyncIterableWith(
      native.pipe(
        Stream.interruptWhen(RpcClientRuntime.aborted(signal)),
        Stream.catchCause((cause) => Stream.fail(new EventFailure(cause))),
      ),
      context,
    ),
  )
  const subscribe = <Type extends EventType = EventType>(input?: { readonly types?: ReadonlyArray<Type> }) =>
    Stream.fromAsyncIterable(shared.subscribe({ types: input?.types }), (error) => error).pipe(
      Stream.catch((error) =>
        Stream.failCause(error instanceof EventFailure ? error.cause : Cause.fail(new ClientError({ cause: error }))),
      ),
    )
  return {
    ...raw,
    event: { ...raw.event, subscribe },
    rpc: Object.assign(
      RpcClientRuntime.make(
        (input, options) => raw.rpc.call(input).pipe(Effect.provideService(CurrentHeaders, options?.headers)),
        subscribe,
      ),
      raw.rpc,
    ),
  }
})
