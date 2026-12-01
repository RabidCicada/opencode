/** Request and socket implementations bound to an OpenCode backend by the caller. */
export interface ClientTransport {
  readonly fetch: typeof globalThis.fetch
  readonly openSocket?: (url: URL, headers?: Record<string, string>) => WebSocket
}

/** Resolve a client transport for a backend URL without serializing credentials. */
export type ResolveTransport = (url: string) => Promise<ClientTransport | undefined>
