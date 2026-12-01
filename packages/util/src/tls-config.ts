export * as TlsConfig from "./tls-config.js"

import { Option, Schema } from "effect"

const certificateFiles = {
  cert_file: Schema.NonEmptyString,
  key_file: Schema.NonEmptyString,
  passphrase_env: Schema.optional(Schema.NonEmptyString),
}

const Profile = Schema.Struct({ ...certificateFiles, ca_file: Schema.optional(Schema.NonEmptyString) })
const bindings = Schema.Record(Schema.String, Schema.NonEmptyString)
const Manifest = Schema.Struct({
  profiles: Schema.optional(Schema.Record(Schema.String, Profile)),
  mcp: Schema.optional(
    Schema.Record(Schema.String, Schema.Struct({ url: Schema.NonEmptyString, profile: Schema.NonEmptyString })),
  ),
  backend: Schema.optional(bindings),
  outbound: Schema.optional(bindings),
  desktop: Schema.optional(bindings),
  listen: Schema.optional(
    Schema.Struct({ ...certificateFiles, client_ca_file: Schema.NonEmptyString, url: Schema.NonEmptyString }),
  ),
})

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(Manifest), { onExcessProperty: "error" })

export interface Loaded {
  readonly manifest: typeof Manifest.Type
  readonly directory: string
  readonly backend: ReadonlyMap<string, string>
  readonly outbound: ReadonlyMap<string, string>
  readonly desktop: ReadonlyMap<string, string>
}

export interface Material {
  readonly cert: string
  readonly key: string
  readonly ca?: string
  readonly passphrase?: string
}

export interface Resolved {
  readonly origin: string
  readonly tls: Material
}

export async function load(file = process.env.OPENCODE_TLS_CONFIG): Promise<Loaded | undefined> {
  if (file === undefined) return undefined
  const { readFile } = await import("node:fs/promises")
  const { dirname, resolve } = await import("node:path")
  const contents = await readFile(file, "utf8").catch(() => undefined)
  const manifest = decode(contents)
  if (Option.isNone(manifest))
    throw new Error("Could not load OPENCODE_TLS_CONFIG. Check that it is a readable TLS profile manifest.")
  // Reject ambiguous entries even if their keys have different spellings, for example an explicit default port.
  const desktop = index(manifest.value.desktop, "desktop")
  for (const fingerprint of desktop.values()) {
    if (!certificateFingerprint(fingerprint)) throw new Error("A desktop TLS binding requires a SHA-256 fingerprint.")
  }
  return {
    manifest: manifest.value,
    directory: dirname(resolve(file)),
    backend: index(manifest.value.backend, "backend"),
    outbound: index(manifest.value.outbound, "outbound"),
    desktop,
  }
}

export async function backend(loaded: Loaded | undefined, url: string | URL): Promise<Resolved | undefined> {
  if (!loaded) return undefined
  const endpoint = httpsURL(url)
  if (!endpoint || endpoint.search) return undefined
  const name = loaded.backend.get(base(endpoint))
  if (name === undefined) return undefined
  return { origin: endpoint.origin, tls: await profile(loaded, name) }
}

export async function outbound(loaded: Loaded | undefined, url: URL): Promise<Resolved | undefined> {
  if (!loaded || !httpsURL(url)) return undefined
  const name = loaded.outbound.get(url.origin)
  if (name === undefined) return undefined
  return { origin: url.origin, tls: await profile(loaded, name) }
}

export async function profile(loaded: Loaded, name: string, label = "TLS"): Promise<Material> {
  const profiles = loaded.manifest.profiles
  if (!profiles || !Object.hasOwn(profiles, name))
    throw new Error(`The ${label} binding references an unknown certificate profile.`)
  const entry = profiles[name]
  return material(loaded, entry, entry.ca_file, label)
}

export async function listener(loaded: Loaded | undefined) {
  if (!loaded?.manifest.listen) return undefined
  const entry = loaded.manifest.listen
  const url = httpsURL(entry.url)
  if (!url || url.href !== `${url.origin}/`)
    throw new Error("The TLS listener requires an HTTPS origin without a path, query, or credentials.")
  const tls = await material(loaded, entry, entry.client_ca_file, "TLS listener")
  if (!tls.ca) throw new Error("The TLS listener requires a client CA file.")
  return { ...tls, ca: tls.ca, url: url.origin }
}

export function certificateFingerprint(value: string) {
  const hex = value.trim().replaceAll(":", "").toLowerCase()
  return /^[0-9a-f]{64}$/.test(hex) ? hex : undefined
}

function httpsURL(value: string | URL) {
  const url = URL.parse(value.toString())
  return url?.protocol === "https:" && !url.username && !url.password && !url.hash ? url : undefined
}

function base(url: URL) {
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`
}

function index(entries: Readonly<Record<string, string>> | undefined, kind: "backend" | "outbound" | "desktop") {
  const indexed = new Map<string, string>()
  const origins = kind !== "backend"
  for (const [key, name] of Object.entries(entries ?? {})) {
    const url = httpsURL(key)
    if (!url || url.search || (origins && url.href !== `${url.origin}/`))
      throw new Error(`Each ${kind} TLS binding requires an HTTPS ${origins ? "origin" : "base URL"}.`)
    const canonical = origins ? url.origin : base(url)
    if (indexed.has(canonical)) throw new Error(`The TLS manifest has duplicate ${kind} bindings.`)
    indexed.set(canonical, name)
  }
  return indexed
}

async function material(
  loaded: Loaded,
  entry: Pick<typeof Profile.Type, "cert_file" | "key_file" | "passphrase_env">,
  caFile: string | undefined,
  label: string,
): Promise<Material> {
  const passphrase = entry.passphrase_env ? process.env[entry.passphrase_env] : undefined
  if (entry.passphrase_env && passphrase === undefined)
    throw new Error(`The ${label} profile's key passphrase environment variable is missing.`)
  const { readFile } = await import("node:fs/promises")
  const { resolve } = await import("node:path")
  const read = (name: string) => readFile(resolve(loaded.directory, name), "utf8")
  const [cert, key, ca] = await Promise.all([
    read(entry.cert_file),
    read(entry.key_file),
    caFile ? read(caFile) : undefined,
  ]).catch(() => {
    throw new Error(`Could not read the ${label} profile's certificate, key, or CA file.`)
  })
  await validate({ cert, key, ca, passphrase }).catch(() => {
    throw new Error(`The ${label} profile has an invalid certificate, CA, private key, or passphrase.`)
  })
  return { cert, key, ca, passphrase }
}

async function validate(tls: Material) {
  const { createPrivateKey, X509Certificate } = await import("node:crypto")
  const readCertificates = (bundle: string) => {
    const certificates = bundle.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g)
    if (!certificates) throw new Error("Expected a PEM certificate")
    return certificates.map((pem) => new X509Certificate(pem))
  }
  const leaf = readCertificates(tls.cert)[0]
  if (tls.ca !== undefined) readCertificates(tls.ca)
  if (!leaf.checkPrivateKey(createPrivateKey({ key: tls.key, passphrase: tls.passphrase })))
    throw new Error("Certificate and key must match")
}
