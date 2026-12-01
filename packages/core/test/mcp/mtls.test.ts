import { describe, expect } from "bun:test"
import { McpEvent } from "@opencode/schema/mcp-event"
import path from "node:path"
import { Effect, Layer } from "effect"
import { withEnv } from "../fixture/env"
import { tlsCertificates } from "../fixture/tls"
import { tmpdirScoped } from "../fixture/tmpdir"
import { testEffect } from "../lib/effect"
import { serve } from "./fixture/http"
import { remote, until, world } from "./harness"

const it = testEffect(Layer.empty)

describe("remote MCP client certificates", () => {
  it.live("connects and invokes a tool only with the configured identity and trust", () =>
    Effect.gen(function* () {
      const directory = (yield* tmpdirScoped()).path
      const tls = yield* tlsCertificates(directory)
      const server = yield* serve({ era: "modern", events: true, tls })
      const legacy = yield* serve({ era: "legacy", tls })
      const destination = yield* serve({ era: "modern", tls })
      const redirected = new URL("redirect", server.url).href
      const wrongHost = new URL(server.url)
      wrongHost.hostname = "localhost"
      server.intercept((request) => (request.url === redirected ? Response.redirect(destination.url, 307) : undefined))
      yield* Effect.promise(async () => {
        await expect(fetch(server.url, { tls: { ca: tls.ca, rejectUnauthorized: true } })).rejects.toBeInstanceOf(Error)
      })
      const config = path.join(directory, "tls.json")
      const profile = { cert_file: "client.pem", key_file: "client.key", ca_file: "ca.pem" }
      const binding = { url: server.url, profile: "valid" }
      yield* Effect.promise(() =>
        Bun.write(
          config,
          JSON.stringify({
            profiles: {
              valid: profile,
              wrong_ca: { ...profile, ca_file: "other-ca.pem" },
              wrong_client: { ...profile, cert_file: "other-client.pem", key_file: "other-client.key" },
              expired_client: { ...profile, cert_file: "expired-client.pem", key_file: "expired-client.key" },
              missing_key: { ...profile, key_file: "missing.key" },
            },
            mcp: {
              echo: binding,
              legacy: { ...binding, url: legacy.url },
              wrong_ca: { ...binding, profile: "wrong_ca" },
              wrong_client: { ...binding, profile: "wrong_client" },
              expired_client: { ...binding, profile: "expired_client" },
              missing_key: { ...binding, profile: "missing_key" },
              wrong_host: { ...binding, url: wrongHost.href },
              wrong_url: binding,
              redirect: { ...binding, url: redirected },
            },
          }),
        ),
      )
      yield* withEnv({ OPENCODE_TLS_CONFIG: config }, () =>
        Effect.gen(function* () {
          const places = yield* world
          const place = yield* places.open({ servers: { echo: remote(server.url, { pool: true }) } })
          expect(yield* place.settled("echo")).toEqual({ status: "connected" })
          expect(
            yield* place.mcp.callTool({ server: "echo", name: "echo", args: { text: "Hello mTLS" } }),
          ).toMatchObject({
            content: [{ type: "text", text: "Hello mTLS" }],
          })
          const subscription = yield* place.mcp.subscribe("echo", { name: "job.finished" })
          yield* server.opened
          const eventID = server.emit()
          yield* until(
            "mTLS event to arrive",
            Effect.sync(() => place.published(McpEvent.ExperimentalEvent)),
            (events) => events.some((event) => event.data.eventId === eventID),
          )
          yield* place.mcp.unsubscribe(subscription.id)

          yield* place.mcp.add("legacy", remote(legacy.url, { protocol: "legacy" }))
          expect(yield* place.settled("legacy")).toEqual({ status: "connected" })
          expect(
            yield* place.mcp.callTool({ server: "legacy", name: "echo", args: { text: "Legacy mTLS" } }),
          ).toMatchObject({
            content: [{ type: "text", text: "Legacy mTLS" }],
          })
          expect(legacy.sessions()).toBe(1)
          yield* place.mcp.disconnect("legacy")
          expect(legacy.sessions()).toBe(0)

          yield* place.mcp.disconnect("echo")
          yield* place.mcp.connect("echo")
          expect(yield* place.settled("echo")).toEqual({ status: "connected" })

          const handshakes = server.seen.discovers + server.seen.initializations
          for (const entry of [
            { name: "unconfigured", url: server.url },
            { name: "wrong_ca", url: server.url, error: "OpenCode could not verify the MCP server certificate." },
            { name: "wrong_host", url: wrongHost.href, error: "OpenCode could not verify the MCP server certificate." },
            { name: "wrong_client", url: server.url },
            { name: "expired_client", url: server.url },
            { name: "missing_key", url: server.url },
            { name: "wrong_url", url: destination.url },
          ]) {
            yield* place.mcp.add(entry.name, remote(entry.url, { pool: true }))
            const status = yield* place.settled(entry.name)
            expect(status).toMatchObject({ status: "failed" })
            if (entry.error) expect(status).toMatchObject({ error: expect.stringContaining(entry.error) })
            expect(JSON.stringify(status)).not.toContain(directory)
            expect(JSON.stringify(status)).not.toContain("missing.key")
            expect(server.seen.discovers + server.seen.initializations).toBe(handshakes)
          }
          yield* place.mcp.add("redirect", remote(redirected))
          expect(yield* place.settled("redirect")).toMatchObject({
            status: "failed",
            error: expect.stringContaining("redirected a request using a TLS client certificate"),
          })
          expect(destination.seen.methods).toEqual([])
        }),
      )
    }),
  )
})
