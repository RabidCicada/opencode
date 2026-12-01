import { NodeFileSystem } from "@effect/platform-node"
import { OpenCode } from "@opencode/client/effect"
import { Service } from "@opencode/client/effect/service"
import { connectClientMcp } from "@opencode/client/mcp"
import { Service as PromiseService } from "@opencode/client/service"
import { ServerProcess } from "@opencode/server/process"
import { expect } from "bun:test"
import { Effect, Stream } from "effect"
import { FetchHttpClient } from "effect/http"
import path from "node:path"
import { tlsCertificates } from "../../core/test/fixture/tls"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { makeBackendTransportResolver } from "../src/services/backend-transport"
import { ServerConnection } from "../src/services/server-connection"

it.effect("raw API routes stay on the backend and preserve its path prefix", () =>
  Effect.sync(() => {
    const endpoint = { url: "https://opencode.example/remote" }
    expect(ServerConnection.apiUrl(endpoint, "/openapi.json").href).toBe("https://opencode.example/remote/openapi.json")
    expect(ServerConnection.apiUrl(endpoint, "//another.example").origin).toBe("https://opencode.example")
  }),
)

it.live("shares the approved TLS identity over HTTP, SSE and client MCP sockets", () =>
  Effect.gen(function* () {
    const directory = (yield* tmpdirScoped("opencode-mtls-client-")).path
    const fixture = yield* tlsCertificates(directory)
    const read = (file: string) => Effect.promise(() => Bun.file(file).text())
    const server = yield* ServerProcess.start<never, never>({
      hostname: "127.0.0.1",
      port: 0,
      password: "test-password",
      app: { version: "test-version" },
      database: { path: ":memory:" },
      models: { fetch: false },
      config: { directory, project: false, content: "{}" },
      fs: { filewatcher: false },
      tls: {
        cert: yield* read(fixture.files.server),
        key: yield* read(fixture.files.serverKey),
        ca: yield* read(fixture.files.ca),
        url: "https://127.0.0.1:0",
      },
    })

    const config = path.join(directory, "tls.json")
    const registration = path.join(directory, "service.json")
    yield* Effect.promise(() =>
      Bun.write(
        config,
        JSON.stringify({
          profiles: { client: { cert_file: "client.pem", key_file: "client.key", ca_file: "ca.pem" } },
          backend: { [server.url]: "client" },
        }),
      ),
    )
    yield* Effect.promise(() =>
      Bun.write(
        registration,
        JSON.stringify({
          url: server.url,
          pid: process.pid,
          password: "test-password",
          version: "test-version",
        }),
      ),
    )

    const resolveTransport = makeBackendTransportResolver(config)
    const endpoint = yield* Service.discover({ file: registration, resolveTransport }).pipe(
      Effect.provide(NodeFileSystem.layer),
    )
    if (!endpoint?.transport?.openSocket)
      return yield* Effect.die(new Error("Expected the managed backend's TLS profile"))
    const transport = endpoint.transport
    const openSocket = endpoint.transport.openSocket
    const headers = Service.headers(endpoint)
    const client = ServerConnection.client(endpoint)
    yield* Effect.promise(async () => {
      expect(await client.server.info()).toMatchObject({ version: "test-version" })
      const events = client.event.subscribe({ signal: AbortSignal.timeout(5_000) })[Symbol.asyncIterator]()
      try {
        expect(await events.next()).toMatchObject({ done: false, value: { type: "server.connected" } })
      } finally {
        await events.return?.()
      }
      const wrong = new URL(server.url)
      wrong.hostname = "localhost"
      await expect(transport.fetch(wrong)).rejects.toThrow("outside the approved TLS backend origin")
      wrong.protocol = "wss:"
      expect(() => openSocket(wrong)).toThrow("outside the approved TLS backend origin")
      const starts: string[] = []
      const options = { file: registration, command: [], onStart: (reason: string) => starts.push(reason) }
      const reused = await PromiseService.ensure({ ...options, resolveTransport, version: "test-version" })
      expect(reused.url).toBe(server.url)
      expect(reused.transport).toBe(transport)
      await expect(PromiseService.ensure(options)).rejects.toThrow(
        "Could not verify the running HTTPS background service",
      )
      expect(starts).toEqual([])
    })

    const sdk = yield* OpenCode.make({ baseUrl: server.url, headers, transport }).pipe(
      Effect.provide(FetchHttpClient.layer),
    )
    expect(yield* sdk.server.info()).toMatchObject({ version: "test-version" })
    expect(yield* sdk.event.subscribe().pipe(Stream.runHead)).toMatchObject({ value: { type: "server.connected" } })

    const connected = Promise.withResolvers<void>()
    const mcp = yield* Effect.acquireRelease(
      Effect.sync(() =>
        connectClientMcp({
          url: server.url,
          directory,
          name: "tls-client",
          headers,
          tools: [],
          openSocket(url, headers) {
            const socket = openSocket(url, headers)
            socket.addEventListener("open", () => connected.resolve(), { once: true })
            socket.addEventListener(
              "error",
              () => connected.reject(new Error("Certificate-bearing client MCP upgrade failed")),
              { once: true },
            )
            return socket
          },
        }),
      ),
      (value) => Effect.promise(() => value.close()),
    )
    yield* Effect.tryPromise(() => connected.promise)
    yield* Effect.promise(() => mcp.close())
  }),
)
