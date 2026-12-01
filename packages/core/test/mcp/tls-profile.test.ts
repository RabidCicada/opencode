import { expect } from "bun:test"
import { ClientTlsEndpoint } from "@opencode/core/effect/client-tls/endpoint"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Effect } from "effect"
import { join } from "node:path"
import { withEnv } from "../fixture/env"
import { withTempDir } from "../fixture/tmpdir"
import { it } from "../lib/effect"

const profiles = LayerNode.compile(ClientTlsEndpoint.node)
const url = new URL("https://inventory.example.test/mcp")

it.effect(
  "leaves an ordinary MCP connection unconfigured when no TLS manifest is selected",
  withEnv({ OPENCODE_TLS_CONFIG: undefined }, () =>
    Effect.gen(function* () {
      const tls = yield* ClientTlsEndpoint.Service
      expect(yield* tls.resolve("inventory", url)).toBeUndefined()
    }).pipe(Effect.provide(profiles)),
  ),
)

it.effect(
  "fails closed on a malformed manifest without reporting its contents or path",
  withTempDir(({ path }) =>
    Effect.gen(function* () {
      const manifest = join(path, "tls.json")
      yield* Effect.promise(() => Bun.write(manifest, 'malformed "private configuration"'))
      yield* withEnv({ OPENCODE_TLS_CONFIG: manifest }, () =>
        Effect.gen(function* () {
          const tls = yield* ClientTlsEndpoint.Service
          const error = yield* tls.resolve("inventory", url).pipe(Effect.flip)
          expect(error.message).toBe(
            "Could not load OPENCODE_TLS_CONFIG. Check that it is a readable TLS profile manifest.",
          )
        }).pipe(Effect.provide(profiles)),
      )
    }),
  ),
)

it.effect(
  "requires a bound MCP server to use the approved URL and a usable profile",
  withTempDir(({ path }) =>
    Effect.gen(function* () {
      const manifest = join(path, "tls.json")
      yield* Effect.promise(() =>
        Bun.write(
          manifest,
          JSON.stringify({
            profiles: {
              inventory: { cert_file: "private-client.pem", key_file: "private-client.key" },
            },
            mcp: {
              inventory: { url: url.href, profile: "inventory" },
              insecure: { url: "http://inventory.example.test/mcp", profile: "inventory" },
              missing: { url: url.href, profile: "missing" },
            },
          }),
        ),
      )
      yield* withEnv({ OPENCODE_TLS_CONFIG: manifest }, () =>
        Effect.gen(function* () {
          const tls = yield* ClientTlsEndpoint.Service
          expect(yield* tls.resolve("unbound", url)).toBeUndefined()
          for (const target of [
            "https://another.example.test/mcp",
            "https://inventory.example.test:8443/mcp",
            "https://inventory.example.test/other",
          ]) {
            const error = yield* tls.resolve("inventory", new URL(target)).pipe(Effect.flip)
            expect(error.message).toBe("The MCP server URL does not match its approved TLS binding.")
          }
          const insecure = yield* tls.resolve("insecure", url).pipe(Effect.flip)
          expect(insecure.message).toContain("requires an HTTPS URL")
          const missing = yield* tls.resolve("missing", url).pipe(Effect.flip)
          expect(missing.message).toContain("unknown certificate profile")
          const unreadable = yield* tls.resolve("inventory", url).pipe(Effect.flip)
          expect(unreadable.message).toBe("Could not read the MCP TLS profile's certificate, key, or CA file.")
        }).pipe(Effect.provide(profiles)),
      )
    }),
  ),
)
