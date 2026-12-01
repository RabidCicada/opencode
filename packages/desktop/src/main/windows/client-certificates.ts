import { Buffer } from "node:buffer"
import type { App, BrowserWindow, Certificate, WebContents } from "electron"
import { TlsConfig } from "@opencode/util/tls-config"

const renderers = new WeakSet<WebContents>()

export function selectClientCertificate<T extends Pick<Certificate, "fingerprint">>(
  url: string,
  origins: ReadonlyMap<string, string>,
  offered: ReadonlyArray<T>,
) {
  const target = URL.parse(url)
  if (!target || (target.protocol !== "https:" && target.protocol !== "wss:")) return undefined
  if (target.username || target.password) return undefined
  if (target.protocol === "wss:") target.protocol = "https:"
  const configured = origins.get(target.origin)
  const expected = configured && TlsConfig.certificateFingerprint(configured)
  if (!expected) return undefined
  // Electron serializes the Chromium SHA-256 hash as base64, while the manifest uses OpenSSL hex.
  const fingerprint = `sha256/${Buffer.from(expected, "hex").toString("base64")}`
  return offered.find((certificate) => certificate.fingerprint === fingerprint)
}

let installed = false

export function wireClientCertificates(app: App, window: BrowserWindow, isRendererUrl: (url: string) => boolean) {
  if (process.env.OPENCODE_TLS_CONFIG === undefined) return
  renderers.add(window.webContents)
  if (installed) return
  installed = true

  const profiles = TlsConfig.load().catch(() => {
    console.warn("Could not load OpenCode desktop TLS certificate bindings.")
  })
  app.on("select-client-certificate", (event, contents, url, offered, answer) => {
    if (!contents || !renderers.has(contents)) return
    event.preventDefault()
    // Electron's default is to send the first matching identity. Resolve the binding before answering,
    // including when no approved identity is offered. Other WebContents keep their own policies.
    void profiles.then((loaded) => {
      if (!loaded || contents.isDestroyed() || !isRendererUrl(contents.mainFrame.url)) return answer()
      return answer(selectClientCertificate(url, loaded.desktop, offered))
    })
  })
}
