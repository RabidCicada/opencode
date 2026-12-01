# OpenCode server ingress and managed service

## Contract

The `listen` entry in the private `OPENCODE_TLS_CONFIG` manifest opts the OpenCode server into a single HTTPS listener that requires a client certificate. The server loads its certificate chain and private key and a CA bundle for incoming client certificates. An optional passphrase comes from the named environment variable. The client validates the listener certificate and hostname using its own trust configuration. A local OpenCode client also needs a matching `backend` binding and a client certificate profile when the listener requires one.

The listener still requires the configured OpenCode password, a valid browser pairing session, or an existing route-specific credential. The certificate authenticates the peer at the transport layer. It conveys no HTTP permissions, user identity, or authorization role. The client CA bundle defines which certificate issuers are trusted to complete the TLS handshake. Applications and deployments can use separate CAs for server and client certificates without changing the OpenCode contract.

```json
{
  "listen": {
    "url": "https://127.0.0.1:7444",
    "cert_file": "pki/server.pem",
    "key_file": "pki/server.key",
    "client_ca_file": "pki/client-ca.pem"
  },
  "profiles": {
    "local-client": {
      "cert_file": "pki/client.pem",
      "key_file": "pki/client.key",
      "ca_file": "pki/server-ca.pem"
    }
  },
  "backend": {
    "https://127.0.0.1:7444": "local-client"
  }
}
```

Relative certificate paths resolve next to the manifest. If the same CA signs both purposes in a development PKI, both CA fields can refer to the same file. The two roles of the leaf certificate are still distinct. A production server name must match one of the server certificate's SANs. An IP URL requires an IP SAN. A DNS SAN with the text of an IP address does not cover the IP URL.

The `url` value is a bare HTTPS origin. The listener takes its port from that origin, including the implicit HTTPS port 443. A separately supplied port must match. A foreground process may use `https://127.0.0.1:0` with port 0 for test isolation. The process reports the assigned port after binding. Managed services use a fixed port so the configured `backend` origin survives restarts. The hostname used to bind is independently controlled by the foreground `--hostname` flag or the managed service hostname setting. Prefer keeping loopback for local use.

## Why the transport belongs at the listener

`packages/server/src/process.ts` creates a Node-compatible `https.Server` with `requestCert: true`, `rejectUnauthorized: true`, the configured client CA, and a TLS 1.2 minimum. The existing Effect `NodeHttpServer` adapter binds and owns this server in its scope. The adapter already supports the necessary HTTP request and upgrade events here. On the pinned Windows Bun runtime, the `node:https` path rejected a connection without a certificate during a loopback probe and accepted the trusted client. Using the established adapter keeps startup status, dispatch, SSE, and upgrade handling on the same production path and avoids introducing a second HTTP application with its own routing or shutdown rules.

Once the handshake succeeds, `/api/info`, browser navigations, CORS preflight, ticketed WebSocket upgrades, and ordinary API routes enter the existing dispatch. Application credentials remain necessary. In particular, a valid WebSocket ticket cannot get a peer through the TLS handshake. A failed handshake never consumes the ticket or a pairing code. A trusted client that omits the Basic credential on a route that needs it gets the normal HTTP 401. A served HTTPS pairing link sets a `Secure`, `HttpOnly`, `SameSite=Lax` cookie and cookie use with an explicit browser origin requires the same host and HTTPS. The runtime sets this from its own listener configuration without accepting certificate identity or scheme claims from proxy headers.

Binding, advertisement, and authorization stay separate. A wildcard bind may be appropriate when certificate-matching DNS is configured. HTTPS advertises only that configured origin. Enumerating every interface as an IP URL would produce peer-name failures unless each IP appeared in the certificate. The plain HTTP listener keeps its address enumeration behavior. The local `--standalone` helper still gives a command an ephemeral private loopback HTTP lease and strips the lease password from its child tool environment. Use a foreground TLS listener or the managed service for native mTLS ingress. Embedded router deployments own their TLS listener and client certificate enforcement.

## Managed service decisions

The TLS-aware process persists the bound HTTPS URL in its normal private registration file. The file still carries the Basic service password and existing process metadata. It contains no TLS private key, passphrase, certificate contents, or TLS-profile selection. It can still be parsed by the existing registration schema. CLI management commands resolve the correct client transport from the launch environment or the saved service environment. A saved manifest path is normalized before the service process changes to its home directory. In published setup instructions use an absolute path so separate shells and launchers start with the same manifest.

HTTPS health probes and terminal handoff use the endpoint transport. A live HTTPS service with missing trust material or the wrong client identity must surface a connection failure without being treated as a missing service. The restart operation remains explicit. This prevents a failed certificate check from becoming an unintended replacement, plaintext retry, or termination of an otherwise healthy service. Configure an incoming CA that trusts the service client's leaf. Provide encrypted-key passphrases in the environment of each process that uses the key. Saving a secret value with `opencode service set env` puts it in service configuration, so deployment-managed secret injection is preferable for real passphrases.

The Rust client checks the registered PID when an HTTPS health probe cannot verify the service's identity. A live owner makes the failure final, including during startup contention and automatic reconnect. The client surfaces the error before it can use an alternate channel or automatically start a private HTTP helper. A stale registration with no live owner follows the existing recovery path. Supply `OPENCODE_TLS_CONFIG` in the Rust client's environment so its HTTP and WSS connections can load the intended identity.

OpenTunnel currently terminates its own public TLS and forwards to an HTTP target. The native listener requires incoming TLS client certificates directly. A managed service with `listen` configured rejects the simultaneous OpenTunnel option. A direct certificate-valid DNS address can still be used for remote access to the native listener. CLI pairing generates links using that HTTPS address, while the connecting browser first needs a certificate trusted by the listener.

## Machine worker links

With native mTLS configured, the home serves machine links through its WSS route only. The strict setting disables the lazy Iroh listener, including attempts to reopen it for previously paired machines at startup. It also rejects non-WSS reach addresses on invitations. Iroh's QUIC listener is independent of the HTTP listener and does not check the application's client CA. Leaving it open would allow the same machine application link to reach a configured strict home through a different transport. Original plain listeners continue offering Iroh and WebSocket reach. Peer-to-peer Iroh links between workers are independent of the worker-to-home link and continue to rely on their existing paired-key protocol.

The worker still proves its already-paired key or fresh join secret through the Noise handshake after completing client-authenticated WSS. The CLI creates the WSS reach URL from the advertised HTTPS address. This checkout contains the home route, `Link.connect`, and the transport-agnostic `WorkerClient` library. The separate `opencode-worker` executable owns the connection constructor on the worker host. When deploying that executable separately, use a build that can supply a client certificate and server CA to WSS at the configured home origin. A worker transport should never offer the home credential when it connects to another origin or a peer endpoint. The test here uses a Bun stand-in with the production `Link.connect` and `WorkerClient.fromWebSocket`, including a real Noise join and hello after TLS.

## Tests and reconstruction

- The shared test fixture in `packages/core/test/fixture/tls.ts` creates distinct issuers, server/client usages, and an expired client leaf with OpenSSL in a disposable directory. It uses the same PKI generation for inbound and outbound tests. It does not reuse the private keys from the user's ignored demo.
- `packages/server/test/mtls.test.ts` uses the production process entry point. It exercises the client with no certificate, with a different issuer, and with an expired certificate. It also exercises the client rejecting the wrong server CA, valid TLS with missing Basic authorization, successful API access, HTTPS-only server URLs, `Secure` pairing cookies, SSE, and a ticketed WSS connection that first rejects a peer without a certificate.
- The machine case in that test exercises authenticated invitation creation, plaintext reach rejection, WSS-only advertisement, rejection before the handshake without a client certificate, and a successful Noise join over WSS. It confirms the resulting machine is online over WebSocket.
- `packages/server/test/process.test.ts` covers the ordinary listener, pairing, web transforms, event streams, and address advertisement. It ran together with the TLS test and server options tests on Bun 1.4.4 Windows x64.
- An isolated Windows CLI smoke run set the saved manifest path, started the managed service, and discovered the HTTPS registration. Removing the client binding made a second start fail while the first process and its registration stayed live. Restoring the binding allowed restart to a new PID at the same HTTPS URL and an ordinary stop. `service stop` without PTY handoff can still use just the registration when the service settings are broken.
- The native Rust service regression in `packages/cli-rs/crates/service/src/connect.rs` tests a refused connection, a rejected password, and a timed-out probe against a live registered HTTPS PID. The ordinary resolve, standalone fallback, reconnect, and service start paths all leave the registration intact and surface the verification error. The test also offers a healthy HTTP registration in a different channel to catch unintended fallback.
- The rebuilt Windows native CLI reached a real Bun HTTPS listener and reported the separate Python mTLS MCP server as `echo connected`. A correctly configured Rust API WebSocket received the server's client MCP `initialize` frame. An untrusted client identity failed HTTPS and WSS. A trusted identity with the wrong Basic credential failed HTTPS and was rejected with HTTP 401 during the WSS upgrade. The smoke harness then wrote the running server's actual PID to an isolated managed-service registration and confirmed that `service status` reported the HTTPS URL and implicit `mcp list` worked. A bad client certificate or stored password produced a verification error while preserving the live process and registration. The harness shut down both listeners.
- The listener additions affect server options and runtime bindings. There is no change to OpenAPI routes, payloads, or response schemas. A reconstruction that adds protocol fields must regenerate the client with `bun run generate` from `packages/client`.

To bring up a foreground server with the example manifest, set `OPENCODE_TLS_CONFIG` to its absolute path and `OPENCODE_PASSWORD` to a dedicated local test password, then run `opencode serve --hostname 127.0.0.1`. The first terminal prints `server listening on https://127.0.0.1:7444`. In a separate terminal set the same two environment variables and run `opencode --server https://127.0.0.1:7444`. The TUI uses the client profile for HTTPS and WSS, while the server uses the listener files. The source checkout accepts the same arguments after `bun run dev`. Set dedicated `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, and `XDG_STATE_HOME` paths if you also want an isolated state directory and session database for the test.

For a browser smoke test, trust the server CA in the browser, import a separate client identity containing the client private key and certificate chain, and visit the advertised HTTPS URL. Confirm the browser refuses the connection without a suitable identity, signs in with one plus the OpenCode password, and renders session updates over SSE. Open a terminal or a client MCP socket to exercise WSS. Repeat with the wrong client issuer and confirm that clearing the browser's cached client-certificate selection does not create a plaintext fallback. Use a temporary browser profile for reversibility. A browser-managed client certificate is an operating system or browser capability, so behavior with the platform certificate chooser needs manual confirmation on the target browser and operating system.

For managed-service testing, save the absolute manifest path with `opencode service set env OPENCODE_TLS_CONFIG <path>`, then run `opencode service start`, `opencode service status`, `opencode pair`, `opencode service restart`, and `opencode service stop`. Each start and status result should report the configured HTTPS URL. A second terminal with the right client profile should reuse the process. Make the client profile temporarily inaccessible in a separate shell or use a wrong client certificate and verify discovery reports the connection failure while the original PID remains alive. The incoming listener needs a fixed port for these tests. Restore the client identity before replacing the service.
