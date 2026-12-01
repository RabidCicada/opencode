import path from "node:path"
import { Effect } from "effect"

export const tlsCertificates = Effect.fnUntraced(function* (directory: string) {
  const git = Bun.which("git")
  const openssl =
    Bun.which("openssl") ??
    (process.platform === "win32" && git ? path.resolve(path.dirname(git), "../usr/bin/openssl.exe") : "openssl")
  const run = (args: readonly string[]) =>
    Effect.promise(async () => {
      const child = Bun.spawn([openssl, ...args], { cwd: directory, stdout: "ignore", stderr: "pipe" })
      const stderr = await new Response(child.stderr).text()
      if ((await child.exited) !== 0) throw new Error(`OpenSSL fixture setup failed: ${stderr}`)
    })
  const key = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-noenc"]
  for (const name of ["ca", "other-ca"]) {
    yield* run([
      "req",
      "-x509",
      ...key,
      "-days",
      "2",
      "-subj",
      `/CN=OpenCode test TLS ${name}`,
      "-addext",
      "basicConstraints=critical,CA:TRUE",
      "-addext",
      "keyUsage=critical,keyCertSign",
      "-keyout",
      `${name}.key`,
      "-out",
      `${name}.pem`,
    ])
  }
  for (const leaf of [
    { name: "server", usage: "serverAuth", ca: "ca", extensions: ["-addext", "subjectAltName=IP:127.0.0.1"] },
    { name: "client", usage: "clientAuth", ca: "ca", extensions: [] },
    { name: "other-client", usage: "clientAuth", ca: "other-ca", extensions: [] },
    { name: "expired-client", usage: "clientAuth", ca: "ca", days: "-1", extensions: [] },
  ]) {
    yield* run([
      "req",
      "-new",
      ...key,
      "-subj",
      `/CN=OpenCode test TLS ${leaf.name}`,
      "-addext",
      `extendedKeyUsage=${leaf.usage}`,
      ...leaf.extensions,
      "-keyout",
      `${leaf.name}.key`,
      "-out",
      `${leaf.name}.csr`,
    ])
    yield* run([
      "x509",
      "-req",
      "-in",
      `${leaf.name}.csr`,
      "-CA",
      `${leaf.ca}.pem`,
      "-CAkey",
      `${leaf.ca}.key`,
      "-days",
      leaf.days ?? "2",
      "-copy_extensions",
      "copy",
      "-out",
      `${leaf.name}.pem`,
    ])
  }
  const files = {
    server: path.join(directory, "server.pem"),
    serverKey: path.join(directory, "server.key"),
    ca: path.join(directory, "ca.pem"),
    client: path.join(directory, "client.pem"),
    clientKey: path.join(directory, "client.key"),
    otherCA: path.join(directory, "other-ca.pem"),
    otherClient: path.join(directory, "other-client.pem"),
    otherClientKey: path.join(directory, "other-client.key"),
    expiredClient: path.join(directory, "expired-client.pem"),
    expiredClientKey: path.join(directory, "expired-client.key"),
  }
  return {
    files,
    cert: Bun.file(files.server),
    key: Bun.file(files.serverKey),
    ca: Bun.file(files.ca),
    requestCert: true,
    rejectUnauthorized: true,
  }
})
