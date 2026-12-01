# TypeScript clients and service discovery

The goal is to use one client certificate for a configured OpenCode backend across requests, event streams, and sockets. A successful `/api/info` handshake alone cannot establish that a command uses mTLS. CLI handlers used to construct their own Promise client after the probe, and the terminal and client MCP sockets established separate connections. All those paths take the selected endpoint transport now. The same endpoint still accepts the normal Basic authorization header. TLS authenticates the peer at connection setup, while HTTP authorization and socket tickets preserve their application-level roles.

## Operator configuration

The local operator sets `OPENCODE_TLS_CONFIG` to a file readable by the native client process. A `backend` entry selects a named identity for an exact HTTPS base URL. This example uses `operator` as the profile name.

```json
{
  "profiles": {
    "operator": {
      "cert_file": "./operator-chain.pem",
      "key_file": "./operator.key",
      "ca_file": "./server-ca.pem"
    }
  },
  "backend": { "https://127.0.0.1:7443": "operator" }
}
```

Start a CLI or TUI with `opencode --server https://127.0.0.1:7443`. Set `OPENCODE_PASSWORD` separately if required. The profile key is the configured backend base URL, including its port and path prefix when it has one. HTTP requests and upgrades can use different routes on that same verified backend origin. A DNS alias, alternate port, and direct IP address are distinct origins even when they happen to reach the same listener. The server certificate must match the chosen DNS name or IP through its SAN. The profile's optional `ca_file` supplies private trust anchors, and `passphrase_env` names an environment variable holding an encrypted key's passphrase.

The native CLI selects the profile before its health request. Ordinary HTTPS can still use the runtime's trust store when the selected URL has no profile. A selected profile adds a verified client certificate and forces HTTPS and WSS for its operations. An HTTP password or an existing socket ticket authorizes the application operation independently of the TLS handshake.

## Ownership and SDK API

`packages/client/src/transport.ts` defines a browser-safe request and socket contract. It has no certificate loader and contains no dependencies on Core, Server, Node TLS, or Bun TLS. Browser callers can keep using their normal runtime networking. With the Promise and Effect wrappers, callers can pass a `transport` to `OpenCode.make` and use its `openSocket` member for socket helpers. The Effect wrapper uses `FetchHttpClient` for an explicitly selected fetch and preserves header mapping for both default HTTP headers and per-call RPC headers. The generated client code stays independent of TLS configuration.

Native manifest loading is CLI-owned in `packages/cli/src/services/backend-transport.ts`, using the shared manifest and file validation from Util. The CLI resolver is invocation-scoped. It lazily reads the manifest and memoizes a resolved transport for the exact base URL so a polling managed client reuses its trust and certificate selection. Its socket and fetch closures retain material, but the endpoint and service registration have no serializable PEM or passphrase fields. Start a new CLI or TUI invocation after replacing an identity or trust bundle. The HTTP request lifetime stays independent of idle connection timeouts, so SSE and long operations can use the same identity without changing the existing deadline policy.

On Bun, HTTP uses `fetch` with TLS options on the approved target. `proxy: false` keeps the target certificate out of any proxy TLS handshake. On Node, a resolver-local Undici agent supplies the identity to the `fetch` implementation from the same package. Node's builtin fetch and an imported Undici dispatcher are separate runtime interfaces. The imported Undici also has its own `Request` class. Passing a builtin `Request` directly fails by interpreting it as a string URL. Normalize a builtin `Request` through its URL and standard request attributes before sending it. The socket uses the existing Effect NodeWS wrapper around `ws`. The pinned Bun 1.4.4 implementation of that package supports top-level client cert, key, and CA options and `followRedirects: false`. Earlier Bun versions ignored some of those options. Reprove the upgrade behavior when changing that pin. [Bun 1.4.4 release notes](https://bun.com/blog/release-notes/bun-v1.4.4) · [Bun fetch options](https://bun.com/docs/runtime/networking/fetch)

The destination check occurs before every credentialed request or socket is opened. Certificate-bearing HTTP requests use `redirect: "error"`, and socket upgrades disable redirects. This blocks another handshake even when a trusted service returns a redirect to a second host in the same CA. Lower-level fetch failures receive a safe TLS message. HTTP 401 remains observable for a successfully verified server so the CLI can report a missing or rejected password. Native URL inspection rejects user information and nonsecure schemes on the selected transport.

## Call path coverage

- `ServerConnection.resolve` selects the transport and uses it for an explicit server health check. `ServerConnection.client` constructs a Promise client from the resolved endpoint. Prompt runs, mini sessions, default TUI session lookup, integration authentication, MCP management, model and plugin lists, session commands, and diagnostics use that helper or pass the endpoint's transport directly.
- `opencode api` uses the endpoint fetch for both OpenAPI operation lookup and the requested operation. Session import uses it for the upload to the OpenCode API. Raw request paths resolve relative to the configured backend base, keeping its path prefix and authority. A session downloaded from a different site uses the ordinary fetch and never inherits the OpenCode certificate identity.
- TUI initial access and managed reconnection build the SDK with the endpoint transport. The PTY helper acquires its ticket through that SDK and passes its WSS URL to the selected socket factory. The client MCP tool host passes its own upgrade headers to the same factory. Its connection resets when the endpoint or transport instance changes.
- Service discovery's Effect and Promise adapters accept an optional `resolveTransport` callback. The returned endpoint keeps the transport in process memory. Status, startup polling, replacement, and PTY handoff use it. The service registration continues to convey the URL, version, process identity, and private HTTP credential.
- A running process named by a secure registration must complete TLS and answer the identity-bearing health request. An HTTPS probe failure, unexpected response, wrong PID, or wrong registered version terminates discovery with a configuration error while the owner remains alive. A PID with permissions to signal denied counts as alive. This protects the existing process from contender recruitment and automatic replacement when a CA, client certificate, or password is wrong. Implementations can recover stale registrations after the original process disappears. An explicit stop remains a deliberate request to end the service, and a terminal handoff remains best effort during that stop.

## Tests and remaining human checks

`packages/cli/test/backend-transport.test.ts` generates a temporary CA and leaf certificates, starts the production listener on loopback, and points the native resolver at a private fixture manifest. It exercises Promise health and SSE, Effect health and SSE, and a real client MCP WebSocket. It checks different origin rejection, reuses the bound transport when ensuring a live service, and verifies that a failed HTTPS probe recruits no replacement. The listener's own tests cover certificate trust failures and ticketed upgrades independently. Run these through the pinned Bun and the package's normal test entry point. On the Windows sandbox, loopback-required tests need the same network access used for the earlier MCP harnesses.

A Node-targeted bundle of the native resolver also passed local strict-CA HTTPS and WSS checks on Node 24.22.3. The HTTPS check passed a builtin `Request` with a custom header, which exposed and verified the normalization fix. The focused legacy verification passed 95 Client tests, 5 CLI tests, and 5 TUI tests. Four Client signal tests and three TUI tests reported their existing skips on this host.

For a manual TUI pass, start the patched backend with the configured listener and echo MCP, connect with the configured operator identity, and check `/mcps`. Open a terminal and exercise input after a reconnect. A manual browser or TUI session against an offline model should prompt the echo tool for a known string and inspect its response in the transcript. That validates model selection and tool brokerage in addition to the certificate-verified transports. Invalid CA and missing-client-certificate cases should fail before the server sees a Basic password or a JSON request. The application can still report a bad password for a client with a valid TLS certificate.
