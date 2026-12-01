import { expect } from "bun:test"
import { Identity } from "@opencode/core/machine/identity"
import { Join } from "@opencode/core/machine/join"
import { Link } from "@opencode/core/machine/link"
import { Instance } from "@opencode/core/machine/wire"
import { WorkerClient } from "@opencode/core/machine/worker-client"
import { MACHINE_LINK_PATH } from "@opencode/protocol/groups/machine"
import { MCP_CLIENT_PATH } from "@opencode/protocol/groups/mcp"
import { PTY_CONNECT_TOKEN_HEADER, PTY_CONNECT_TOKEN_HEADER_VALUE } from "@opencode/protocol/groups/pty"
import { Machine } from "@opencode/schema/machine"
import { Effect, Option, Schedule, Schema } from "effect"
import { randomBytes } from "node:crypto"
import { tlsCertificates } from "../../core/test/fixture/tls"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { ServerFetch } from "../src/fetch"
import { ServerProcess } from "../src/process"

declare const WebSocket: {
  new (url: string | URL, options: Bun.WebSocketOptions): globalThis.WebSocket
}

const authorization = `Basic ${btoa("opencode:secret")}`

it.effect("rejects TLS options before binding when the advertised port differs or the embedder owns the listener", () =>
  Effect.gen(function* () {
    const tls = { cert: "certificate", key: "key", ca: "ca", url: "https://127.0.0.1:443" }
    const mismatch = yield* ServerProcess.start<never, never>({ password: "secret", port: 0, tls }).pipe(Effect.flip)
    expect((mismatch as Error).message).toBe("The mTLS listener URL port must match the server port")
    const embedded = yield* ServerFetch.make({ tls }).pipe(Effect.flip)
    expect((embedded as Error).message).toBe("Native TLS listener options require ServerProcess.start")
  }),
)

it.live("requires a client certificate for HTTP, browser pairing, event streams, and a ticketed WebSocket", () =>
  Effect.gen(function* () {
    const directory = (yield* tmpdirScoped("opencode-mtls-listener-")).path
    const fixture = yield* tlsCertificates(directory)
    const read = (file: string) => Effect.promise(() => Bun.file(file).text())
    const ca = yield* read(fixture.files.ca)
    const client = { ca, cert: yield* read(fixture.files.client), key: yield* read(fixture.files.clientKey) }
    const server = yield* ServerProcess.start<never, never>({
      hostname: "127.0.0.1",
      port: 0,
      password: "secret",
      database: { path: ":memory:" },
      models: { fetch: false },
      config: { directory, project: false, content: "{}" },
      fs: { filewatcher: false },
      tls: {
        cert: yield* read(fixture.files.server),
        key: yield* read(fixture.files.serverKey),
        ca,
        url: "https://127.0.0.1:0",
      },
    })

    expect(server.url).toMatch(/^https:\/\/127\.0\.0\.1:\d+$/)
    const info = new URL("/api/info", server.url)
    yield* Effect.promise(async () => {
      await expect(fetch(info, { tls: { ca }, headers: { authorization } })).rejects.toThrow()
      const invalid = {
        ca,
        cert: await Bun.file(fixture.files.otherClient).text(),
        key: await Bun.file(fixture.files.otherClientKey).text(),
      }
      await expect(fetch(info, { tls: invalid, headers: { authorization } })).rejects.toThrow()
      const expired = {
        ca,
        cert: await Bun.file(fixture.files.expiredClient).text(),
        key: await Bun.file(fixture.files.expiredClientKey).text(),
      }
      await expect(fetch(info, { tls: expired, headers: { authorization } })).rejects.toThrow()
      await expect(
        fetch(info, { tls: { ...client, ca: await Bun.file(fixture.files.otherCA).text() } }),
      ).rejects.toThrow()
    })
    const missingPassword = yield* Effect.promise(() => fetch(info, { tls: client }))
    expect(missingPassword.status).toBe(401)
    const authed = yield* Effect.promise(() => fetch(info, { tls: client, headers: { authorization } }))
    expect(authed.status).toBe(200)
    expect(yield* Effect.promise(() => authed.json())).toMatchObject({ urls: [server.url] })

    const pair = yield* Effect.promise(() =>
      fetch(new URL("/api/pair", server.url), { method: "POST", tls: client, headers: { authorization } }),
    )
    const { code } = (yield* Effect.promise(() => pair.json())) as { code: string }
    const pairing = new URL(`/auth/connect/${code}`, server.url)
    yield* Effect.promise(async () => {
      await expect(fetch(pairing, { tls: { ca } })).rejects.toThrow()
    })
    const paired = yield* Effect.promise(() =>
      fetch(pairing, { tls: client, redirect: "manual", headers: { accept: "text/html" } }),
    )
    expect(paired.status).toBe(302)
    const cookie = paired.headers.get("set-cookie") ?? ""
    expect(cookie).toContain("Secure")
    expect(
      (yield* Effect.promise(() => fetch(info, { tls: client, headers: { cookie: cookie.split(";")[0] } }))).status,
    ).toBe(200)
    expect(
      (yield* Effect.promise(() =>
        fetch(info, { tls: client, headers: { cookie: cookie.split(";")[0], origin: `http://${info.host}` } }),
      )).status,
    ).toBe(401)

    const events = yield* Effect.promise(() =>
      fetch(new URL("/api/event", server.url), { tls: client, headers: { authorization } }),
    )
    expect(events.status).toBe(200)
    const reader = events.body?.getReader()
    if (!reader) return yield* Effect.die(new Error("Expected a TLS event stream"))
    yield* Effect.promise(async () => {
      const opened = await reader.read()
      expect(new TextDecoder().decode(opened.value)).toContain("server.connected")
      await reader.cancel()
    })

    const socket = new URL(MCP_CLIENT_PATH, server.url)
    socket.searchParams.set("location[directory]", directory)
    socket.searchParams.set("name", "tls-test")
    const token = new URL(socket)
    token.pathname += "/token"
    const issued = yield* Effect.promise(() =>
      fetch(token, {
        method: "POST",
        tls: client,
        headers: { authorization, [PTY_CONNECT_TOKEN_HEADER]: PTY_CONNECT_TOKEN_HEADER_VALUE },
      }),
    )
    expect(issued.status).toBe(200)
    const { data } = (yield* Effect.promise(() => issued.json())) as { data: { ticket: string } }
    socket.protocol = "wss:"
    socket.searchParams.set("ticket", data.ticket)
    expect(yield* Effect.promise(() => upgraded(socket, { ca }))).toBe(false)
    expect(yield* Effect.promise(() => upgraded(socket, client))).toBe(true)
  }),
)

it.live("invites a machine over WSS and requires both a trusted client certificate and the Noise handshake", () =>
  Effect.gen(function* () {
    const directory = (yield* tmpdirScoped("opencode-mtls-worker-")).path
    const { files } = yield* tlsCertificates(directory)
    const read = (file: string) => Effect.promise(() => Bun.file(file).text())
    const ca = yield* read(files.ca)
    const client = { ca, cert: yield* read(files.client), key: yield* read(files.clientKey) }
    const server = yield* ServerProcess.start<never, never>({
      hostname: "127.0.0.1",
      port: 0,
      password: "secret",
      database: { path: ":memory:" },
      models: { fetch: false },
      config: { directory, project: false, content: '{ "experimental": { "machines": true } }' },
      fs: { filewatcher: false },
      tls: { cert: yield* read(files.server), key: yield* read(files.serverKey), ca, url: "https://127.0.0.1:0" },
    })
    const socket = new URL(MACHINE_LINK_PATH, server.url)
    socket.protocol = "wss:"
    const reach = [{ type: "url" as const, url: socket.href }]
    const api = new URL("/api/experimental/machine", server.url)
    const invite = (reach: ReadonlyArray<Machine.Reach>) =>
      Effect.promise(() =>
        fetch(api, {
          method: "POST",
          tls: client,
          headers: { authorization, "content-type": "application/json" },
          body: JSON.stringify({ name: "tls-worker", reach }),
        }),
      )
    const insecure = yield* invite([{ type: "url", url: socket.href.replace(/^wss:/, "ws:") }])
    expect(insecure.status).toBe(400)
    const invited = yield* invite(reach)
    expect(invited.status).toBe(200)
    const payload = yield* Effect.promise(() => invited.json())
    const invitation = yield* Schema.decodeUnknownEffect(Schema.Struct({ data: Machine.Invite }))(payload)
    expect(invitation.data.reach).toEqual(reach)
    expect(yield* Effect.promise(() => upgraded(socket, { ca }))).toBe(false)

    const join = Option.getOrThrow(Join.decode(invitation.data.join))
    const carrier = yield* WorkerClient.fromWebSocket(new WebSocket(socket, { tls: client }))
    const worker = yield* Link.connect(carrier, {
      home: join.home,
      identity: Identity.fromSeed(randomBytes(32)),
      secret: join.secret,
    })
    worker.send({
      type: "hello",
      protocol: 3,
      os: "linux",
      arch: "x64",
      home: "/home/test",
      instance: Instance.make("test"),
      processes: [],
    })

    const status = Effect.fnUntraced(function* () {
      const response = yield* Effect.promise(() => fetch(api, { tls: client, headers: { authorization } }))
      const body = yield* Effect.promise(() => response.json())
      return yield* Schema.decodeUnknownEffect(Schema.Struct({ data: Schema.Array(Machine.Info) }))(body)
    })
    const listed = yield* status().pipe(
      Effect.repeat({
        until: (result) => result.data[0]?.status.type === "online",
        schedule: Schedule.spaced("20 millis").pipe(Schedule.upTo({ duration: "5 seconds" })),
      }),
    )
    expect(listed.data).toMatchObject([
      { id: "tls-worker", status: { type: "online", connection: { type: "websocket" } } },
    ])
  }),
)

function upgraded(url: URL, tls: Bun.TLSOptions) {
  return new Promise<boolean>((resolve) => {
    const socket = new WebSocket(url, { tls })
    socket.addEventListener("error", () => resolve(false), { once: true })
    socket.addEventListener(
      "open",
      () => {
        socket.close()
        resolve(true)
      },
      { once: true },
    )
  })
}
