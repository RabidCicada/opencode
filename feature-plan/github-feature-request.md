# Add opt-in native mutual TLS for OpenCode and remote MCP

## Problem

Some deployments require mutual TLS between the OpenCode backend and remote MCP services, and between users' OpenCode clients and that backend. Existing provider model TLS settings cover an inference transport. Remote MCP, MCP OAuth, integration authentication, the OpenCode listener, and OpenCode's own client and socket transports use other paths. A deployment needs a consistent way to provision identities for those paths and keep using ordinary MCP status, sign-in, streaming, and terminal features.

## Proposed behavior

- Let the backend present a client certificate to an explicitly configured remote Streamable HTTP MCP endpoint. Apply it to discovery, tool calls, streaming and reconnect across supported protocol versions. Show TLS failures in existing MCP connection details.
- Let `opencode serve` and the managed service offer a native HTTPS listener that requires a verified client certificate. Continue enforcing existing OpenCode passwords, sessions, pairing and route tickets after the handshake.
- Let OpenCode clients present an identity to a configured backend over HTTPS and WSS. Carry the selection through health probes, the API, long-lived event streams, terminal connections and client MCP. Use the same connection options for server-backed commands such as `opencode auth` and `opencode mcp auth`.
- Let the backend use explicitly approved identities for programmatic OAuth and integration requests when those upstream servers also require mTLS. Distinguish the MCP resource's client identity, the issuer's client identity, and browser-owned identities for consent pages.

## Suggested implementation order

1. **Private configuration and remote MCP.** Add a process-owned manifest with references to PEM chains, private keys, an optional CA and optional passphrase variable. Bind a named MCP entry to its exact resource URL. Apply the transport at the existing Streamable HTTP fetch boundary on Bun and Node. Use a fingerprint of certificate and trust material in pool and retained catalog identities. Reuse MCP status and retry. This is independently useful for certificate-only endpoints and existing static headers.
2. **Listener and managed service.** Extend the native listener with an explicit HTTPS origin, server key and client CA. Require a verified client certificate before HTTP dispatch and upgrades. Report the certificate-valid URL through private service discovery. Treat a live HTTPS registration with failed TLS or app authentication as a connection error. Normal discovery must leave that process running. Use a fixed advertised HTTPS port for a managed listener. Preserve the private standalone child lease and the existing embedded-host ownership model.
3. **OpenCode transports.** Carry per-endpoint fetch and socket construction through handwritten SDK boundaries. Let the native CLI resolve private config and share the transport with the TUI. Use the same effective rustls policy for the native Rust client's HTTP and WSS. Keep browser bundles free of key-loading code. A browser can connect with its platform identity. Electron can select a matching certificate offered by the platform for an explicitly approved origin.
4. **Outbound authentication.** Use the MCP resource binding for its own discovery and challenge. Resolve explicitly configured authorization-server origins independently for metadata, registration, token exchange and refresh. Apply the same scoped mechanism to configured `/.well-known/opencode` sources, remote config and Console device/token endpoints. Keep existing OAuth authorization and credential storage. Treat RFC 8705 endpoint aliases and issuer-specific proof of possession as an explicit interoperability slice with a real issuer.
5. **Release qualification.** Run real certificate fixtures for both network hops. Verify API, SSE, WSS, browser pairing and service restart. Test platform-managed browser and packaged Electron identity selection. Publish configuration and rotation instructions and a way to run the MCP fixture without a hosted model.

## Gotchas worth reviewing

- **Config exposure.** Resolved OpenCode config documents can appear in `/api/config` after substitution. Use operator-owned key paths outside that config graph. Project and remotely loaded configuration can describe an endpoint, while only trusted local configuration can grant it a certificate.
- **TLS policy applies before routing.** A valid app password, socket ticket or machine join secret cannot bypass a strict listener. Advertise DNS names in the server certificate or IP addresses that have IP SANs. Mark HTTPS pairing cookies `Secure` using local listener state.
- **A redirect can disclose a TLS identity during the new handshake.** Stripping the HTTP Authorization header alone is insufficient. Reject redirects for certificate-bearing native transports and use exact origin matching including port. Prefer direct sockets for bound identities so HTTPS proxy handling cannot accidentally use the same certificate.
- **Scopes and rotation matter.** Keep identities out of global HTTP clients and separate sessions and pools by identity and trust. Settle startup errors distinctly from application 401 responses. Restart processes to refresh PEM material for the initial release and verify old streams are drained.
- **Runtime and hosting details differ.** Bun and Node have different fetch and dispatcher behavior. Node built-in `Request` objects need normalization before npm Undici accepts them in this path. Web clients depend on platform certificate selection. Electron's renderer-origin CORS and platform key store need packaged runtime qualification. A native strict listener must account for alternate carriers such as the separate Iroh machine acceptor and OpenTunnel's independent public termination before presenting a strict ingress guarantee.
- **TLS and OAuth authenticate different things.** A certificate can satisfy the token endpoint's transport requirement while normal OAuth client registration and PKCE still apply. Certificate-bound access tokens and advertised `mtls_endpoint_aliases` need targeted RFC 8705 behavior and interoperability tests. [RFC 8705](https://www.rfc-editor.org/rfc/rfc8705.html)

## Acceptance tests

- A client with the intended CA and certificate can discover and call a fixture MCP tool. Missing, expired, untrusted and wrong-hostname certificates fail at the expected boundary. A redirect target sees no certificate or request.
- A valid TLS peer with an invalid OpenCode password gets HTTP 401. A peer with no client certificate cannot reach HTTP or consume a WebSocket ticket. A valid peer receives SSE and connects through WSS.
- A background service stays live when discovery runs with a missing or invalid client profile. Explicit restart and stop still work with the configured origin.
- MCP OAuth can complete PKCE and refresh when the resource and issuer require different identities. Existing unauthenticated and OAuth-only fixtures still pass. An unbound certificate-required issuer sees no authenticated request.
- Browser status, retry and terminal behavior work with an eligible browser identity. A deterministic MCP fixture validates the core transport without requiring an LLM. A separate end-to-end test with a tool-capable local model verifies the user-facing tool invocation.

The manifest spelling and rollout flagging are open to maintainer feedback. The important compatibility constraints are opt-in configuration, independent application authorization, and keeping keys outside regular project and API configuration.
