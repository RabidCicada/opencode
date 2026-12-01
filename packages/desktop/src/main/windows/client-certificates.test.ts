import { describe, expect, test } from "bun:test"
import { selectClientCertificate } from "./client-certificates"

describe("desktop client certificate selection", () => {
  const chosen = { fingerprint: "sha256/zc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc3Nzc0=" }
  const offered = [{ fingerprint: "sha256/q6urq6urq6urq6urq6urq6urq6urq6urq6urq6urq6s=" }, chosen]
  const bindings = new Map([["https://server.example:8443", "CD:".repeat(31) + "CD"]])

  test("selects only the specific identity offered for the configured origin", () => {
    expect(selectClientCertificate("https://server.example:8443/api/info", bindings, offered)).toBe(chosen)
    expect(selectClientCertificate("wss://server.example:8443/api/pty", bindings, offered)).toBe(chosen)
    expect(
      selectClientCertificate("https://server.example:8443/api/info", bindings, offered.slice(0, 1)),
    ).toBeUndefined()
  })

  test("declines an identity for an unapproved origin or plaintext connection", () => {
    for (const url of [
      "https://server.example/api/info",
      "https://different.example:8443/api/info",
      "http://server.example:8443/api/info",
      "https://credential@server.example:8443/api/info",
    ]) {
      expect(selectClientCertificate(url, bindings, offered)).toBeUndefined()
    }
  })
})
