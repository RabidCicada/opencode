# Outbound MCP and integration authentication

## Goal and baseline

The backend can contact a remote MCP resource and an OAuth issuer that have independent client-certificate requirements. It can also contact a configured HTTPS OpenCode Console or an authenticated `/.well-known/opencode` source. This builds on the original certificate-only MCP slice, where `oauth: false` was intentionally required until discovery and refresh used the same TLS policy as the resource transport.

The product process must retain PKCE, issuer binding, refresh locking, server redirects, and OAuth sign-in behavior for ordinary unprofiled integrations. The browser owns the identity for browser consent. OpenCode owns only the identity for HTTP requests its backend makes.

## Manifest and trust boundaries

Configure the backend process with `OPENCODE_TLS_CONFIG` pointing to a private JSON manifest. `profiles` still declares named PEM certificate and key paths, an optional server CA and passphrase environment variable. `mcp` binds a resource's configured name and exact HTTPS URL. `outbound` associates a normalized HTTPS origin, including port, with a certificate profile for OAuth and integrations.

```json
{
  "profiles": {
    "inventory-client": {
      "cert_file": "inventory-client.pem",
      "key_file": "inventory-client.key",
      "ca_file": "inventory-server-ca.pem"
    },
    "issuer-client": {
      "cert_file": "issuer-client.pem",
      "key_file": "issuer-client.key",
      "ca_file": "issuer-server-ca.pem"
    }
  },
  "mcp": {
    "inventory": {
      "url": "https://inventory.example.test/mcp",
      "profile": "inventory-client"
    }
  },
  "outbound": {
    "https://login.example.test": "issuer-client"
  }
}
```

- The MCP resource identity is selected only after the configured resource name and URL match the trusted manifest. Project-provided MCP settings remain ordinary endpoint settings and cannot grant a certificate to a different endpoint.
- MCP OAuth probing and protected-resource discovery at the resource origin reuse the MCP identity. For a different origin, metadata, registration, and token requests receive a certificate only when the operator bound that exact HTTPS origin in `outbound`. Add a separate entry for any different origin serving a metadata, registration, or token endpoint. Use a separate origin when the resource and issuer need different client identities.
- Unprofiled programmatic endpoints use the existing fetch. They receive no certificate or custom CA from other bindings. For an mTLS-bound resource, the OAuth selector also prevents ordinary fallback fetch from automatically redirecting an authorization request. An endpoint selected through a certificate policy rejects redirects explicitly. Use the endpoint's final URL. For Console data endpoints that redirect to object storage, the signed-storage URL convention and strict profile policy need explicit interoperability design in an upstream review.
- A configured CA establishes trust for the corresponding TLS transport and hostname verification still applies. mTLS and OAuth address different layers. MCP bearer authorization and OAuth state and PKCE checks still apply. A transport handshake failure for a bound resource stops sign-in before discovery can choose a guessed issuer.
- Manifest parsing belongs in the process-owned loader. PEM material is neither expanded into `/api/config` documents nor serialized to the client. Errors around expanded well-known URLs report the origin without copying a secret-bearing URL or response. OAuth token request warning logs record status and error code without logging the credential endpoint response body.

## Implementation map and lifetimes

1. Keep public MCP configuration shape unchanged. `Mcp.makeEntry` validates and attaches the pre-existing `ClientTlsEndpoint.Resolved` to each configured resource target. Keep its fingerprint in the connection pool and retained catalog key. A TLS identity can therefore never share a pooled connection or a retained catalog with a different identity even when the URL and the account are equal.
2. `packages/core/src/mcp/client.ts` creates the resource sender once in the scope that owns the Streamable HTTP transport. Fetch applies to startup probes, legacy initialization, tools, and stream requests. Legacy `DELETE` and transport close execute before the sender scope closes. The verified resource certificate remains the same across negotiated protocol variants.
3. `packages/core/src/mcp/oauth.ts` constructs an authorization fetch that selects the resource sender or an independently approved origin sender. An authorization attempt owns this selector through redirect completion and DCR/PKCE for the lifetime of the authorization scope. A refresh allocates a new managed scope around discovery, token response reading, and credential conversion. Refresh never relies on the lifetime of a stale resource connection or a previous login. Existing credential serialization prevents an old refresh from replacing a newer credential.
4. `packages/core/src/effect/client-tls/outbound.ts` caches a scoped native sender for each approved origin it encounters. A failed profile can be retried without reverting to ordinary fetch. The optional Effect `HttpClient` wrapper preserves the original client for an unbound origin. For a bound origin, it routes the same Effect request through `FetchHttpClient` with the verified certificate sender, including request headers, body, response decoding, and unload on scope close. Programmatic Console integrations and well-known fetches opt into the wrapper at their existing dependency boundaries. Global HTTP fetch and arbitrary project tooling do not acquire client identities.
5. `packages/core/src/wellknown.ts` applies the policy both to the manifest fetch and any advertised authenticated remote config. Each origin is looked up independently. A failed source may still use its existing cached config according to normal well-known behavior. A public origin advertised by a manifest cannot receive the original origin's client certificate.
6. `packages/core/src/plugin/provider/opencode.ts` applies the same wrapper to device code, poll, refresh, follow-up user or organization requests, config, artifacts, and other Console HTTP operations. Console event watches use their existing HTTPS long-poll path for a profiled origin. This covers authorization-bearing polling without ever attempting an unprofiled WebSocket upgrade. Its ordinary WebSocket and poll fallback remain supported for unprofiled destinations.

## OAuth profile and RFC 8705 boundary

The verified scenario is transport-layer mTLS in combination with ordinary authorization code, DCR, and bearer token refresh. A provider requiring a certificate at its directly advertised HTTPS token endpoint works when the certificate and host are configured. A preregistered client ID without a client secret is sent in the form by the pinned MCP SDK. An issuer that obtains a certificate-bound token and expects the same TLS identity at its resource needs the same certificate in both bindings. Whether the issuer actually binds or revokes tokens is server policy.

RFC 8705 modes and automatic `mtls_endpoint_aliases` discovery are the conditional upstream interoperability slice. The pinned MCP SDK has an `addClientAuthentication` hook but selects default authentication from HTTP Basic, client secret POST, and public client modes. It reads the top-level `token_endpoint` for exchange and refresh. Standalone support for automatic aliases would need an explicit mode, safe parsing and mapping of the advertised alias, origin-policy checks on alias hosts, and a preflight that rejects token exchange when no profile is selected. Test that the SDK's issuer and endpoint checks still apply and use the same certificate for bound tokens across exchange, refresh, and the resource. Check rotation and error reporting against a real issuer before claiming that interoperable mode. [RFC 8705](https://www.rfc-editor.org/rfc/rfc8705.html)

## Validation and manual checks

- Core tests generate test-only short-lived certificates. `test/mcp/mtls.test.ts` covers modern and legacy lifecycle, tool discovery and invocation, live MCP events, reconnect, legacy session `DELETE`, rejected certificates and unapproved redirect destinations. `test/mcp/oauth.test.ts` creates two HTTPS listeners. Their client CAs differ, so the wrong identity at either origin fails before HTTP. The test proves DCR, pasted redirect, token exchange, MCP authentication, and refresh. It also proves that an issuer without an approved binding receives no HTTP requests.
- `test/wellknown.test.ts` covers a certificate-required well-known source and authenticated remote config. `test/plugin/provider-opencode.test.ts` uses a certificate-required Console stand-in for device code, token and authenticated follow-up. Existing Console watches and OAuth tests cover the ordinary transport behavior.
- From `packages/core`, run `bun run test test/mcp/mtls.test.ts test/mcp/oauth.test.ts test/wellknown.test.ts test/plugin/provider-opencode.test.ts test/plugin/provider-opencode-watches.test.ts`. These tests use real loopback sockets; a sandbox must permit listening and connecting locally.
- With a development IdP and an MCP fixture, give the MCP resource and authorization server separate TLS bindings. In `/mcps`, trigger sign-in, complete the browser consent if it is reachable, or use the pasted callback flow. Verify **Connected**, list the fixture's echo tool, then ask the offline model to call it with a known string. Use an issuer with a short token expiry or have it reject the old token once. Repeat the echo call and confirm that refresh uses the issuer's certificate and the resource still uses the resource certificate.
- Remove the issuer origin from the manifest, restart, and repeat sign-in. A certificate-required issuer should reject the request before authentication completes. Restore the binding, restart, and check success. If both test origins need to be separate while using a localhost fixture, use different ports. A second port on the same hostname is a distinct origin.
