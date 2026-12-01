# Linux setup and verification

OpenCode's native HTTPS listener, outbound MCP and OAuth, and CLI and TUI TLS transports share the same code across Linux and Windows. The `packages/desktop/src/main/windows` directory contains Electron `BrowserWindow` code used on Linux too. Linux Desktop obtains client identities from Chromium's NSS store. The backend and command-line clients read PEM material from the private operator manifest. See [Desktop and browser setup](05-native-apps-and-browser.md) for the isolated Linux NSS procedure.

## Run from a local archive

The Linux x64 GNU/Linux archive contains the standalone executable and its license. Extract it on the target host and run the executable directly. You can also install it into your account's local bin directory. Bun, Node.js, and npm are build tools and are optional at runtime for this executable.

```sh
mkdir -p ./opencode-mtls
tar -xzf opencode-2.4.3-mtls.2-linux-x64.tar.gz -C ./opencode-mtls
./opencode-mtls/opencode --version
install -D -m 0755 ./opencode-mtls/opencode "$HOME/.local/bin/opencode"
```

## Run the localhost fixture

Use Python 3 and OpenSSL 3 from your Linux distribution. The fixture archive contains two directories of Python scripts. Extract both under `.cache` in your working directory. `prepare.py` generates a separate test CA for each hop and creates the OpenCode configuration and private TLS manifests. Linux uses the same JSON fields as Windows.

```sh
umask 077
python3 .cache/mtls-full-demo/prepare.py
python3 .cache/mtls-mcp-echo/echo.py
```

Use a separate terminal for the backend. Set `OPENCODE_TLS_CONFIG` to the manifest visible to that process. For a checked-out source tree with pinned Bun and installed dependencies, replace `opencode` with `bun run dev`.

```sh
demo="$PWD/.cache/mtls-full-demo"
export OPENCODE_TLS_CONFIG="$demo/server-tls.json"
export OPENCODE_CONFIG="$demo/opencode.json"
export OPENCODE_PASSWORD='mtls-loopback-test-only'
export OPENCODE_DISABLE_MODELS_FETCH=1
opencode serve --hostname 127.0.0.1 --port 4843
```

Use a third terminal for the client. The `client-tls.json` manifest contains the client identity and trust for the backend. Set `OPENCODE_TLS_CONFIG` on the client as well when using `dev:live`, `dev:vite:live`, or the Rust CLI. The development scripts pass an explicit service URL, so the saved service environment does not supply the script's client identity.

```sh
demo="$PWD/.cache/mtls-full-demo"
export OPENCODE_TLS_CONFIG="$demo/client-tls.json"
export OPENCODE_PASSWORD='mtls-loopback-test-only'
opencode --server https://127.0.0.1:4843 mcp list
opencode --server https://127.0.0.1:4843
```

The listener URL must match a SAN in the server certificate. Prefer absolute manifest paths in service environments. The PEM paths within a manifest can be relative to the manifest file. Restrict the keys to their owning account and run on an unprivileged port unless your host is already configured to allow low-port binding. For internal managed service startup, use the combined service manifest as described in [ingress and managed service](02-ingress-and-service.md). An external process supervisor can run the foreground `opencode serve` command directly.

## Check both hops with the compiled Linux executable

After `prepare.py`, run the verifier with an absolute path to the executable. It creates isolated runtime state and chooses its own loopback ports. The optional deterministic model tests a real echo tool call in addition to inventory, missing-certificate rejection, application HTTP 401, and embedded web assets. Use [manual testing](06-verification-and-manual-testing.md) for a real local model and interactive TUI and web checks.

```sh
python3 .cache/mtls-mcp-echo/echo.py --self-test
python3 .cache/mtls-full-demo/verify.py /absolute/path/to/opencode --with-model
```

## Build and run focused source tests

From a clean source checkout on Linux with the Bun version pinned in `package.json`, run `bun install --frozen-lockfile`. Install Node.js for the Vite build. Build the x64 GNU/Linux baseline target with the repository's build script. Choose an unused output directory. The default build embeds its own web UI archive and writes `cli-linux-x64-baseline/bin/opencode` under the output directory.

```sh
OPENCODE_TARGET=linux-x64-baseline bun run --cwd packages/cli build --skip-install --outdir=/absolute/path/to/new-build
(cd packages/core && bun run test test/mcp test/wellknown.test.ts test/plugin/provider-opencode.test.ts)
(cd packages/server && bun run test test/mtls.test.ts test/process.test.ts test/machine-link.test.ts)
(cd packages/cli && bun run test test/backend-transport.test.ts)
```
