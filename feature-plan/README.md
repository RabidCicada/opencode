# Native OpenCode mutual TLS

This folder records the implementation and reimplementation decisions for opt-in mutual TLS in OpenCode. The starting point was `dev` at `cbc97db33d`. The deployment model uses identities scoped to the process and destination, with OpenCode application authorization layered above connection authentication.

## Read in order

1. [Private profiles and remote MCP](01-profiles-and-mcp.md) records the first milestone and the secure transport and cache design.
2. [Ingress and managed service](02-ingress-and-service.md) describes the listener, secure browser sessions, service lifecycle and worker carrier.
3. [TypeScript clients](03-typescript-clients.md) covers the SDK, CLI, TUI, HTTP, event feeds and sockets.
4. [Outbound authentication](04-outbound-auth.md) covers MCP OAuth, well-known integrations and Console requests.
5. [Native clients and browsers](05-native-apps-and-browser.md) covers the Rust transport and Electron and browser identity ownership.
6. [Verification and manual testing](06-verification-and-manual-testing.md) lists the tested paths, local two-hop run and manual checks.
7. [GitHub feature request body](github-feature-request.md) is ready to paste into an upstream issue. It describes independently reviewable changes and decisions to revisit with maintainers.

8. [Linux setup and verification](07-linux.md) gives Linux commands for the server, clients, and the two-hop test fixture.

## Which files the operator supplies

Ordinary OpenCode configuration still describes MCP servers and models. The private file selected with `OPENCODE_TLS_CONFIG` describes certificate use. All certificate paths are relative to the private manifest, and the manifest can be divided by role across processes:

| Field | Owner and match |
| --- | --- |
| `profiles` | Named outbound PEM identity, optional server CA, optional key passphrase variable |
| `mcp` | OpenCode backend, matching MCP name and exact canonical resource URL |
| `outbound` | OpenCode backend, matching approved HTTPS origins for OAuth and integration requests |
| `listen` | OpenCode backend, loading its TLS key and client CA for the advertised HTTPS origin |
| `backend` | CLI or native automation, matching a configured OpenCode backend base URL |
| `desktop` | Electron main process, matching an HTTPS origin to a platform client leaf fingerprint |

The same manifest can contain several roles for a development run. Use a client-specific manifest where a client process has a different filesystem, a different account or a different identity. Give it access only to the files for its role.
