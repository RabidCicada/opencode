# Private TLS profiles and remote MCP

## Motivation

The first requirement was for the OpenCode process to present its own client certificate to a remote Streamable HTTP MCP server. Users needed normal tool discovery, invocation and retry from `/mcps` and the web app. The original implementation already had certificate-capable Bun and Node fetch adapters for model inference, but MCP and integration authentication reached their endpoints through different fetch paths.

The production change belongs in transport and configuration code. MCP treats the successful handshake like any other connection and exposes the existing connected and failed statuses. This lets TUI and web users use `echo` in an ordinary prompt and inspect connection failures in the existing details views.

## Configuration boundary

`OPENCODE_TLS_CONFIG` names a trusted, process-local JSON file. Run the OpenCode process with this environment variable in the operator's shell or service environment. File locations are resolved relative to that file. A profile contains a PEM client certificate chain, key, optional CA bundle, and optional name of a passphrase environment variable. Absolute file paths work as well. The process uses its usual CA store when the profile has no explicit CA bundle. An explicit bundle supplies trust for that connection. Both modes perform hostname verification.

Keep key material outside the standard configuration graph. `Config.Service` expands `{file:…}` and `{env:…}` for normal configuration, and `/api/config` exposes resolved documents. Project files, integration documents, runtime MCP registration, and plugin config may supply the MCP name and URL. The private manifest independently approves the pair. An invalid manifest errors when a TLS-aware path needs it. A mismatch on a bound name is reported as a configuration failure for that MCP entry. Approving a name and URL makes the identity available to OpenCode at Locations using that deliberately approved pair.

```json
{
  "profiles": {
    "inventory-client": {
      "cert_file": "certs/inventory-client.pem",
      "key_file": "certs/inventory-client.key",
      "ca_file": "certs/inventory-ca.pem"
    }
  },
  "mcp": {
    "inventory": {
      "url": "https://inventory.example.internal/mcp",
      "profile": "inventory-client"
    }
  }
}
```

The ordinary OpenCode entry for this example is `mcp.servers.inventory` with the same URL. Set `oauth: false` when the remote server grants access using the client certificate alone or with a static header credential. See the outbound authentication notes when the resource also expects an OAuth token.

## Implementation sequence

1. Define and validate manifest shape at the trusted boundary. The initial MCP-only milestone kept this loader in Core. The completed tree uses `packages/util/src/tls-config.ts` so CLI, Core and desktop share file handling, canonical identities and validation without adding a Core dependency to the SDK client. Separate binding namespaces distinguish MCP resource URLs, OpenCode backend base URLs, upstream auth origins, the listener identity, and Electron's identity selection.
2. Construct Core's process-global `ClientTlsEndpoint.Service`. Resolve a profile after parsing the MCP target and retain its certificate material as a redacted in-memory value. Publish only safe errors and keep filesystem paths, PEM contents and passphrases out of MCP status and API responses. The manifest contains only paths and environment variable names.
3. Make MCP's actual Streamable HTTP sender use the transport for initialize, catalog, notifications, execution and reconnect. Bun applies per-request TLS settings. Node uses a scoped Undici dispatcher so an identity and CA cannot be borrowed through a shared default agent. Close the dispatcher with the MCP connection scope. Senders enforce HTTPS and exact origin, including port, at dispatch. They reject redirects before a request to the destination can be made. For MCP, validation matches the resource URL before the SDK adds its own protocol query parameters.
4. Include certificate chain and CA fingerprints in both connection pool and saved tool catalog identities. The paired private key is already validated against the leaf. The hash distinguishes behavior and avoids serializing the underlying files into stable IDs. Leave the old key shape intact for ordinary MCP entries. Materialized configuration fails before a saved catalog can be loaded under an unintended identity. Prepare new entries before disposing an old one so interruption during file reads cannot replace a live entry with a partially built one.
5. Report transport failures via existing MCP status. The diagnostic distinguishes common invalid CA or hostname errors from a generic handshake failure. Some runtimes only report a reset when a remote listener refuses the client certificate. Preserve a small set of transient network error codes so normal retry still applies without exposing raw runtime messages. OAuth HTTP failures continue to have their own status path.

## Security and operator behavior

- Treat `mcp` bindings as destination authorization. An operator binds the exact canonical resource URL, including its path and query when present. A certificate-bound sender checks the origin again at dispatch.
- Certificate presentation depends on the peer requesting it in TLS. Verify that the remote listener enforces client authentication with a negative no-certificate probe. A successful resource request alone cannot prove that its listener requires one.
- Restart the backend and clients that consume rotated material. Bring up the new CA alongside the old CA during a planned transition as permitted by the deployment and remove the old trust after the rotation. An established HTTP stream or WebSocket uses the identity from its own handshake.
- Provision the manifest through a trusted launcher or managed service configuration. A development shell or environment loader can set `OPENCODE_TLS_CONFIG`, so use a trusted working directory when launching source builds. File permissions govern other processes' access to private keys. A shell tool running as the same operating-system user can read files that user can read. Transport isolation does not change filesystem permissions.
- Native certificate-bearing transports use direct connections and reject redirects. With some runtime proxy implementations the same TLS settings may otherwise be applied to an HTTPS proxy connection. Unprofiled connections still use the normal proxy behavior.
- Cloudflare Workers and other embedded hosts own platform certificate bindings. Native filesystem paths and PEM senders are for the process runtimes that support them. Embedding applications can choose their own transport through the existing host hooks.
- Existing provider `settings.tls` served as the starting point for runtime adapters. Compatibility for the existing model transport and ordinary MCP settings is covered by the provider and MCP regression suites.

## Evidence and replication

`packages/core/test/mcp/mtls.test.ts` creates short-lived test certificates and calls the real MCP service with a certificate-verifying loopback fixture. It exercises a positive tool call, reconnect, unauthenticated and untrusted clients, expired credentials, wrong server trust and hostname, wrong resource binding, and redirect containment. A rejected client cannot reach MCP dispatch. Local OpenSSL comes from PATH on Unix and optionally from Git for Windows. The source TUI and Chromium UI tests verify the same status and retry contracts without an LLM.

The untracked `.cache/mtls-mcp-echo` fixture gives humans a minimal local Python MCP server. It is separate from the repository's automated fixture and requires only Python to run with generated credentials. Its `--self-test` proves the listener enforces client certificates independently of OpenCode. Do not transfer its test CA private key to a real deployment.
