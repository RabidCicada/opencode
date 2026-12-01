# Verification and local manual testing

## Two-hop loopback setup

This checkout has an ignored Python echo fixture in `.cache/mtls-mcp-echo` and a generator in `.cache/mtls-full-demo`. OpenSSL is used to prepare short-lived test certificates, then Python's standard library serves the fixture. It uses a separate CA and leaf identities from the OpenCode ingress so the backend's MCP identity alone cannot authenticate to OpenCode. Keep the fixture and its generated private keys on the test machine.

The local `opencode-mtls-loopback-fixture.zip` distribution contains the scripts. Extract it under the test host's `.cache` directory so `mtls-mcp-echo` and `mtls-full-demo` remain siblings. The generator creates the certificates and configuration on that host. The scripts use the Python 3 standard library on Windows and Linux. On Linux, use `python3` and OpenSSL on `PATH` or pass `--openssl /absolute/path/to/openssl`.

From the checkout root in PowerShell, generate the ready configurations and start the echo server:

```powershell
python .cache/mtls-full-demo/prepare.py
python .cache/mtls-mcp-echo/echo.py
```

If OpenSSL is missing from `PATH`, pass its executable with `--openssl`. A standard Git for Windows installation often provides a native build at `C:\Program Files\Git\mingw64\bin\openssl.exe`.

If you want automatic model selection for the demo, pass an available local model ID to the generator, for example `--model ollama/qwen3:4b` after that model is loaded. This is independent of the TLS configuration. The JSON can also be edited directly. The MCP endpoint defaults to `https://127.0.0.1:7443/mcp` and OpenCode listens at `https://127.0.0.1:4843`.

In a second terminal, start the OpenCode server with the server manifest. This example starts the source checkout. For an extracted package, run `opencode.exe serve --hostname 127.0.0.1 --port 4843` with the same environment.

```powershell
$env:Path = "$(Resolve-Path .cache/bun-toolchain/bun-windows-x64-baseline);$env:Path"
$demo = (Resolve-Path .cache/mtls-full-demo).Path
$env:OPENCODE_CONFIG = Join-Path $demo 'opencode.json'
$env:OPENCODE_TLS_CONFIG = Join-Path $demo 'server-tls.json'
$env:OPENCODE_PASSWORD = 'mtls-loopback-test-only'
$env:OPENCODE_DISABLE_MODELS_FETCH = '1'
bun run dev serve --hostname 127.0.0.1 --port 4843
```

In a third terminal, target the listener with a different role manifest. Wait for the backend to start before running the inventory command. MCP registration can load asynchronously in a fresh Location. Open `/mcps` in the TUI or repeat inventory after the backend reports the MCP entry.

```powershell
$env:Path = "$(Resolve-Path .cache/bun-toolchain/bun-windows-x64-baseline);$env:Path"
$demo = (Resolve-Path .cache/mtls-full-demo).Path
$env:OPENCODE_TLS_CONFIG = Join-Path $demo 'client-tls.json'
$env:OPENCODE_PASSWORD = 'mtls-loopback-test-only'
bun run dev --server https://127.0.0.1:4843 mcp list
bun run dev --server https://127.0.0.1:4843
```

For the Windows ZIP or offline npm package, set the same client environment and run the corresponding executable. The ZIP includes the web UI and runs without Bun or npm installed. The npm tarball installs a separate `opencode-mtls` command. Install it into a directory you control on the target host.

```powershell
npm install --global --offline --prefix .\opencode-local .\opencode-mtls-offline-2.4.3-mtls.2.tgz
.\opencode-local\opencode-mtls.cmd --version
.\opencode-local\opencode-mtls.cmd --server https://127.0.0.1:4843 mcp list
```

With the executable from the ZIP, the analogous commands are `opencode.exe --version`, `opencode.exe --server https://127.0.0.1:4843 mcp list`, and `opencode.exe --server https://127.0.0.1:4843` for the TUI. From the directory containing the executable, use `.\opencode.exe` in PowerShell. The separate `opencode-native.exe` debug build takes the same `--server` argument. For native CLI service startup, place the packaged `opencode.exe` next to it or point `OPENCODE_TS_BIN` to that executable.

For a real tool call with your offline model, use `/models` and select a tool-capable local model. Open `/mcps` and check that `echo` is connected. Send `Use the echo MCP tool with the message hello from this mTLS session`. Inspect the tool result for the exact message, and check the stand-in MCP process for the `tools/call` HTTP request. Prefer a single predictable local tool so the result depends on both certificate-authenticated hops. If the selected model answers in prose, ask it explicitly to call the tool and verify the emitted tool event. A catalog or protocol test can distinguish transport success from a model that chooses not to call.

## Negative checks

Use a separate client process for each check so an existing TLS connection cannot be reused:

1. Omit `OPENCODE_TLS_CONFIG` from the client. Confirm OpenCode rejects the missing client identity before HTTP.
2. Restore the valid identity and set an incorrect application password. Confirm the handshake reaches HTTP and authorization returns 401.
3. Point the client profile to another CA or use a host that is absent from the listener SAN. Confirm certificate verification fails without changing the client identity policy.
4. Set the OpenCode outbound MCP profile to a wrong client certificate. Confirm the already-authenticated TUI reports `echo` as failed with details. Restore and restart the backend, then verify it reconnects with the valid identity.
5. Open a terminal from the TUI and run a harmless command. This exercises PTY ticket admission and the WebSocket. Close and reopen it after a restart to check reconnection.

## Browser and packaged desktop

For a browser on the same host, use the HTTPS address shown by the server. Add the backend test CA to the trust store used by an isolated browser profile. Import a test PFX for `backend-credentials/certs/client.pem` and `client.key`. A browser certificate prompt should show the client leaf. Sign in with the normal application password and open **Session details → MCP**. Start a session, verify the event feed drives the UI, call the tool as above, and open a terminal for WSS. A fresh browser profile without an eligible identity should fail the handshake.

Create the test PFX from the checkout in a local PowerShell session. OpenSSL prompts for an export password.

```powershell
$identity = (Resolve-Path .cache/mtls-full-demo/backend-credentials/certs).Path
openssl pkcs12 -export -inkey "$identity/client.key" -in "$identity/client.pem" -certfile "$identity/ca.pem" -out "$identity/client.pfx"
```

For Electron, launch the application with a desktop-only manifest containing a `desktop` entry for the exact OpenCode origin and the SHA-256 fingerprint of the eligible certificate. Start the test backend separately with the listener manifest. The sidecar inherits the Desktop launch environment, so including the same `listen` section would also ask the sidecar to bind to that port. Add the HTTPS server and Basic credentials through the normal settings. Set `OPENCODE_DESKTOP_TEST_ROOT` to an empty test directory to isolate app data. Compare same-origin web and Electron behavior if desktop fails on the API preflight. Try a fingerprint that does not match the installed client leaf and an unapproved origin. These tests require your platform certificate store and the actual packaged Electron build. See [native client notes](05-native-apps-and-browser.md) for the selection boundaries.

## OAuth checks with a specific identity provider

Use both the ready fixture and any separate identity provider required by your deployment. Remote HTTP test fixtures cover the resource and issuer case independently. A browser accessing a certificate-required authorization *page* uses its own OS identity. The backend presents its configured certificate when it performs HTTPS discovery, registration or token exchange. An issuer relying on advertised RFC 8705 endpoint aliases or certificate-bound access tokens needs a dedicated interoperability pass with that issuer. See [outbound authentication](04-outbound-auth.md) for the implemented contract.

## Checks to run

- Root `bun run check` covers lint and TypeScript package checks. Run the scoped package tests from their usual directories. Loopback tests require localhost sockets.
- Core `bun run test test/mcp` covers the normal protocols, OAuth and transport integration. Install OpenSSL 3.x for these Bun test fixtures. The certificate-only Python fixture can also be tested with `python .cache/mtls-mcp-echo/echo.py --self-test`.
- After generating the test credentials, run `python .cache/mtls-full-demo/verify.py C:\path\to\opencode.exe` to check the packaged CLI and both TLS hops without a model. Add `--with-model` to include a deterministic local OpenAI-compatible SSE stub. This exercises normal session execution, a real `tools/call` to the echo over mTLS, and the echoed value in the packaged CLI output. Both modes start their own loopback listeners on available ports.
- Server `bun run test test/mtls.test.ts` exercises native TLS before dispatch. The CLI backend transport suite covers certificate-bearing HTTPS, SSE and sockets through the real native listener.
- Run the Rust package's cargo wrapper from `packages/cli-rs`. On a Windows host where native dependency checkout paths exceed the OS limit, shorten the Cargo root. The Rust version is pinned in `rust-toolchain.toml`.
- The existing TUI and web MCP status tests exercise error display and retry. A real browser handshake smoke test uses a stand-in server and a test browser context, as described in the browser notes.

## Recorded results

| Scope | Result on Windows x64 |
| --- | --- |
| Repository lint and TypeScript | `bun run check` passed all 37 tasks. |
| Core | 322 tests passed and one skipped across MCP, well-known, model adapters and Console integration. The MCP tool call and OAuth stand-ins used real TLS. |
| Ingress and machines | 43 tests passed across native HTTPS, process and options, machine link and Iroh behavior. An isolated CLI smoke verified managed status, restart, stop and protection of a live listener on failed discovery. |
| TypeScript clients | Native listener tests exercised Promise and Effect SDK health and SSE and a real client-MCP WebSocket. Node 24 exercised HTTPS and WSS separately. Focused Client, CLI and TUI regressions passed. |
| Web app | The built web UI in the final packaged executable passed headless Chromium handshake, pairing, API, SSE and WSS checks. The MCP status and retry Playwright regression passed. Test trust was limited to disposable fixture material. |
| Native Rust | The pinned MSVC build and 107 API and service tests passed. Real explicit and managed `opencode-native mcp list` found the echo through both TLS hops. A failed TLS identity or saved password left the live service and registration intact. WSS succeeded with the approved identity and rejected an independently issued certificate. |
| Electron | The corrected Electron bundle compiled and passed package entry-point, native binding and sidecar inspection. It is packaged as an unsigned Windows development build. Platform certificate-store and renderer preflight qualification still use the manual checks above. |
| Local distributions | `2.4.3-mtls.2` passed native executable two-hop smoke testing, including a model-driven echo via a deterministic local stub, embedded web assets, missing-client-certificate rejection and a separate HTTP 401. The ZIP contains that executable. The npm tarball installed with `--offline` and an empty npm cache. |

The human checks cover actual offline model tool choice and result rendering, terminal interaction in the TUI, platform browser certificate selection, and packaged desktop OS certificate-store and cross-origin behavior. These need a real local model, a user-controlled OS identity and trust store, or both. A deployment that uses certificate-bound OAuth tokens or its own worker executable also needs interoperability qualification with that issuer or worker.

The additional Rust `opencode-local` unit run passed 44 tests. In the same package's cross-runtime test target, 18 tests failed when the Bun oracle could not load extended-length Windows paths such as `\\?\C:\SWDev\opencode\packages\util\src\flock.ts`. The file exists and imports with a normal Windows path. Those failures occurred before the cross-runtime assertions. Run that target on a host where Bun can load the oracle's absolute paths to complete that coverage.
