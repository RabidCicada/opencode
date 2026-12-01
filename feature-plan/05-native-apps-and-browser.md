# Browser, Electron and native Rust client

## Browser

Serve the web app on the same HTTPS origin as the OpenCode API and allow the browser to choose a client certificate from its platform identity store. Same-origin hosting covers assets, API requests, event streams and WebSocket upgrades under the same TLS policy. OpenCode's browser JavaScript starts from the browser's own origin and can continue to use normal fetch and WebSocket primitives. The browser operator provisions an OS or browser identity and server trust without putting PEM keys in app storage.

On a Windows test host, install the test server CA in the appropriate test browser trust store and import a PFX containing the client leaf and its private key into a dedicated test profile. On macOS use an isolated login or test keychain. Remember that an IP-based URL must match an IP SAN, while a DNS hostname must match a DNS SAN. A certificate trusted for `localhost` still needs an IP SAN when visiting `https://127.0.0.1`.

Same-origin WebSockets use `wss`. The WebSocket's application ticket still protects admission. Same-origin bearer or Basic credentials, cookies and the TLS identity have different lifecycles. A browser can reuse a live socket or its certificate selection until a browser process or profile is restarted. Use a clean browser profile or connection for a no-identity check.

The source and packaged Windows backend were checked with an isolated Playwright Chromium process. With the temporary HTTPS origin pinned to the test leaf's SPKI, a missing client certificate and an independently issued certificate were rejected. The valid client reached HTTP 401 before app pairing, then loaded the real web asset bundle, set the `Secure`, `HttpOnly` and `SameSite=Lax` session cookie, made a same-origin API request, received `server.connected` over SSE and opened a ticketed socket over WSS. Playwright supplied the fixture identity for that origin, and no OS trust settings changed. This confirms the browser transport path while leaving the target OS certificate picker to manual testing. Source-mode Windows test serving normalizes filesystem asset separators to match the URL keys in the packaged archive.

## Electron

The packaged app's renderer uses Chromium networking from its own `oc://renderer` origin. Electron may otherwise select the first installed identity a server requests. The main-process handler opts into explicit selection when the trusted manifest is configured. It answers only for the application's live top-level windows. Electron's embedded browser pane has its own separate session guard. The app renderer receives certificate-selection outcomes through Chromium and never receives PEM key material or a private key file path.

An example manifest section is:

```json
{
  "desktop": {
    "https://127.0.0.1:4843": "64-hex-character-SHA-256-leaf-certificate-fingerprint"
  }
}
```

Replace the example value with the SHA-256 fingerprint of the client leaf. The loader accepts plain hex or colon-delimited pairs. Obtain the fingerprint with `openssl x509 -in client.pem -noout -fingerprint -sha256`. The selected identity must already be available to the Electron certificate prompt as an eligible platform identity. Main-process selection checks HTTPS or WSS, exact origin and port, and a matching offered fingerprint. A configured manifest with an absent selection sends no identity for that request. The empty selection is deliberate when the fingerprint is unavailable, the window closes, or the request concerns an unapproved origin.

Electron calculates the fingerprint from the leaf certificate and serializes it using Chromium's `sha256/<base64>` encoding. Convert the manifest's hex value to that representation when selecting a certificate. The regression test uses the encoding provided by Electron so a change in the comparison cannot accidentally approve an unrelated identity or decline the intended one. [Electron certificate converter](https://github.com/electron/electron/blob/v44.9.1/shell/common/gin_converters/net_converter.cc#L81-L98) · [Chromium fingerprint serialization](https://github.com/chromium/chromium/blob/main/net/base/hash_value.cc#L23-L53)

The early window path loads the renderer before the rest of the app graph initializes. Wire the certificate handler before loading both the early window and later windows. Maintain the WebContents boundary so site panes and external content retain their own policies.

Important interoperability checks use a packaged Electron build with the actual certificate trust mechanism. Verify the backend health probe and a write with Basic credentials, event streaming, and a PTY WebSocket. Chromium's client-certificate behavior on CORS preflights can differ from its behavior on the authenticated request. Test an allowed `oc://renderer` origin and a denied origin separately. If a particular Chromium/OS combination cannot present the selected identity through this renderer path, capture the browser network error and test the corresponding same-origin web path before changing CORS. An alternative privileged main-process transport would need its own origin allowlist, streaming cancellation, and WebSocket integration review.

### Linux certificate store and Desktop validation

Electron 44.9.1 embeds Chromium 152 and uses the Linux NSS client certificate store. Chromium checks an existing `$HOME/.pki/nssdb` first, then `$XDG_DATA_HOME/pki/nssdb`. When `XDG_DATA_HOME` is unset, the second location is `$HOME/.local/share/pki/nssdb`. Start a new process with a disposable home and data directory so Chromium finds only the test trust and identity. The `windows` source directory contains the shared Electron `BrowserWindow` code used on Linux as well. [Electron release](https://releases.electronjs.org/release/v44.9.1) · [Electron client certificate store implementation](https://github.com/electron/electron/blob/v44.9.1/shell/browser/electron_browser_client.cc#L873-L885) · [Chromium NSS directory lookup](https://chromium.googlesource.com/chromium/src/crypto/+/cd0cd74231854ee6c56ae566ffd4d32bf994b8cc%5E%21/)

Use a test user or Linux VM with a desktop session, OpenSSL, `certutil` and `pk12util`. The NSS tools are provided by `libnss3-tools` on Debian and Ubuntu or `nss-tools` on Fedora. Start the separately configured mTLS backend first. From the directory containing the generated `.cache` fixture, prepare the Desktop environment using Bash. Change `desktop` to the absolute path of the Linux Desktop executable or AppImage you built.

```bash
desktop=/absolute/path/to/opencode-desktop.AppImage
identity="$PWD/.cache/mtls-full-demo/backend-credentials/certs"
desktop_test=$(mktemp -d)
desktop_db="$desktop_test/data/pki/nssdb"
install -d -m 700 "$desktop_test/home" "$desktop_db"

certutil -N --empty-password -d "sql:$desktop_db"
certutil -A -d "sql:$desktop_db" -t 'C,,' -n 'OpenCode loopback test CA' -i "$identity/ca.pem"
openssl pkcs12 -export -name 'OpenCode loopback client' -inkey "$identity/client.key" \
  -in "$identity/client.pem" -certfile "$identity/ca.pem" -out "$desktop_test/client.p12"
pk12util -i "$desktop_test/client.p12" -d "sql:$desktop_db"
certutil -L -d "sql:$desktop_db"

fingerprint=$(openssl x509 -in "$identity/client.pem" -noout -fingerprint -sha256 | cut -d= -f2)
printf '{"desktop":{"https://127.0.0.1:4843":"%s"}}\n' "$fingerprint" > "$desktop_test/desktop-tls.json"

HOME="$desktop_test/home" XDG_DATA_HOME="$desktop_test/data" \
  OPENCODE_DESKTOP_TEST_ROOT="$desktop_test" OPENCODE_TLS_CONFIG="$desktop_test/desktop-tls.json" \
  "$desktop"
```

Use the PKCS#12 export password when prompted during import. The CA entry establishes server trust and the separate PKCS#12 import supplies the private key NSS needs to answer the server's certificate request. Keep the empty database password confined to this disposable test store. The bundled localhost sidecar can still use its normal HTTP setup because the Desktop manifest only contains `desktop` bindings. Password-protected NSS slots that require an interactive token unlock need separate testing. OpenCode does not register Electron's Linux token password prompt. [Chromium certificate management](https://chromium.googlesource.com/chromium/src/+/HEAD/docs/linux/cert_management.md) · [Electron Linux token password handler](https://github.com/electron/electron/blob/v44.9.1/docs/api/app.md#appsetclientcertrequestpasswordhandlerhandler-linux)

Add `https://127.0.0.1:4843` in Desktop server settings with the backend's Basic credentials. Check the remote server health indicator, open a session, verify live updates, and start a remote terminal to exercise WSS. Repeat from a fresh process with a mismatched or missing desktop fingerprint while keeping the same NSS identity and server CA. The replacement must fail during TLS. Repeat with the right fingerprint and the wrong Basic password to check that application authentication still runs. Restart between scenarios so Chromium cannot reuse a live connection or a cached certificate selection. A same-origin browser reaching the same endpoint helps diagnose a failure confined to the Desktop renderer.

## Native Rust client

The existing transport pools ordinary HTTP clients globally and shares one lazy native trust verifier across ordinary Reqwest and WebSocket connections. Build a separate, matching rustls configuration for explicitly bound OpenCode backend traffic and use it for both Reqwest and tokio-tungstenite. Keep native platform trust when `ca_file` is absent. Use the explicit root store when a CA file is supplied. Scope TLS session state and HTTP pooling to the binding.

The executable reads the same `backend` and `profiles` manifest sections through serde. The process resolves by normalized host, port and matching application path, preferring a more specific configured deployment prefix. Path comparison uses a segment boundary. A profile registered at `/work` covers `/work/api/info`. A sibling like `/workspace/api/info` requires its own binding. Managed registration probes use a root-relative health route and the native listener publishes an origin without a path prefix. Normalize `wss` to the HTTPS binding's authority. HTTPS requests made through the normal SDK client preserve the Basic auth and error contracts. The scoped connection uses a direct route and rejects redirects before sending a request to a new host. That keeps the certificate bound to the approved peer even if HTTP Authorization would have been stripped at a redirect.

The native Rust profile reader accepts unencrypted PEM keys using rustls' native PEM reader. Use the existing Node or Bun client when an encrypted PEM and `passphrase_env` are required. The Rust package's dependency policy and existing ring-backed rustls were kept. Protect the unencrypted client key with operating-system permissions, and keep reference paths in the operator manifest.

The native CLI and hosted web surfaces both require the same integration gates as the TypeScript TUI. Check a valid identity, no identity, wrong CA, connection to a second origin, and WSS alongside a real mTLS OpenCode server. Test the browser and Electron with the platform's normal trust verifier. Headless tests using fixture-specific trust are separate from OS key-store acceptance.

On Windows, a debug native build completed with Rust 1.99.1 and the repository's OpenTUI download. A temporarily shortened Cargo root was needed because the `tree-sitter-hcl` git checkout contains nested filenames beyond the normal Windows path limit. The real native CLI reported the echo MCP connected through a strict Bun listener and a separate strict MCP listener. A Rust API client linked to the same build received the server's client MCP `initialize` over WSS. Wrong Basic credentials yielded HTTP 401 with the correct client identity, and the wrong identity was rejected at TLS with the correct server CA. This verifies the client transport independently of the Rust TUI's model and terminal interaction.
