//! Operator-owned identities for OpenCode HTTPS and WSS connections.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use rustls::pki_types::pem::PemObject;
use rustls::pki_types::{CertificateDer, PrivateKeyDer};
use serde::Deserialize;
use url::Url;

use crate::transport::{PlatformVerifier, client_builder_with_tls};

#[derive(Deserialize)]
struct Files {
    cert_file: PathBuf,
    key_file: PathBuf,
    ca_file: Option<PathBuf>,
    passphrase_env: Option<String>,
}

#[derive(Deserialize)]
struct Manifest {
    #[serde(default)]
    profiles: BTreeMap<String, Files>,
    #[serde(default)]
    backend: BTreeMap<String, String>,
}

pub(crate) struct Connection {
    pub(crate) http: reqwest::Client,
    pub(crate) config: Arc<rustls::ClientConfig>,
}

struct Registry {
    directory: PathBuf,
    manifest: Manifest,
    // Longest application path first, so two deployments sharing one HTTPS origin can use different identities.
    bindings: Vec<(Url, String)>,
    connections: Mutex<HashMap<Url, Arc<Connection>>>,
}

pub(crate) fn connection(url: &Url) -> Result<Option<Arc<Connection>>, String> {
    static REGISTRY: OnceLock<Result<Option<Registry>, String>> = OnceLock::new();
    if !matches!(url.scheme(), "https" | "wss") {
        return Ok(None);
    }
    match REGISTRY.get_or_init(|| std::env::var_os("OPENCODE_TLS_CONFIG").map(Registry::load).transpose()) {
        Ok(Some(registry)) => registry.connection(url),
        Ok(None) => Ok(None),
        Err(error) => Err(error.clone()),
    }
}

impl Registry {
    fn load(file: impl AsRef<Path>) -> Result<Self, String> {
        let file = file.as_ref();
        let invalid =
            || "Could not load OPENCODE_TLS_CONFIG. Check that it is a readable TLS profile manifest.".to_owned();
        let contents = std::fs::read(file).map_err(|_| invalid())?;
        let manifest: Manifest = serde_json::from_slice(&contents).map_err(|_| invalid())?;
        let mut bindings = Vec::new();
        for (key, name) in &manifest.backend {
            let url = Url::parse(key).map_err(|_| invalid())?;
            if url.scheme() != "https"
                || !url.username().is_empty()
                || url.password().is_some()
                || url.query().is_some()
                || url.fragment().is_some()
                || name.is_empty()
            {
                return Err("Each backend TLS binding requires an HTTPS base URL.".to_owned());
            }
            let path = url.path().trim_end_matches('/');
            let mut canonical = url.clone();
            canonical.set_path(path);
            if bindings.iter().any(|(previous, _)| previous == &canonical) {
                return Err("The TLS manifest has duplicate backend bindings.".to_owned());
            }
            bindings.push((canonical, name.clone()));
        }
        bindings.sort_by_key(|(url, _)| std::cmp::Reverse(url.path().len()));
        let directory = std::path::absolute(file).map_err(|_| invalid())?.parent().ok_or_else(invalid)?.to_owned();
        Ok(Self { directory, manifest, bindings, connections: Mutex::default() })
    }

    fn connection(&self, url: &Url) -> Result<Option<Arc<Connection>>, String> {
        let Some((base, name)) = self.binding(url) else {
            return Ok(None);
        };
        if !url.username().is_empty() || url.password().is_some() {
            return Err("A TLS-bound OpenCode request cannot contain URL credentials.".to_owned());
        }
        let mut connections = self.connections.lock().expect("TLS profile cache lock");
        if let Some(connection) = connections.get(base) {
            return Ok(Some(connection.clone()));
        }
        let files = self
            .manifest
            .profiles
            .get(name)
            .ok_or("The backend TLS binding references an unknown certificate profile.")?;
        let config = Arc::new(self.tls(files)?);
        let http = client_builder_with_tls(&config)
            .no_proxy()
            .build()
            .map_err(|_| "Could not initialize the OpenCode TLS profile.")?;
        let connection = Arc::new(Connection { http, config });
        connections.insert(base.clone(), connection.clone());
        Ok(Some(connection))
    }

    fn binding(&self, url: &Url) -> Option<&(Url, String)> {
        if !matches!(url.scheme(), "https" | "wss") {
            return None;
        }
        self.bindings.iter().find(|(base, _)| {
            let prefix = base.path().trim_end_matches('/');
            base.host() == url.host()
                && base.port_or_known_default() == url.port_or_known_default()
                && (url.path() == prefix
                    || url.path().strip_prefix(prefix).is_some_and(|suffix| suffix.starts_with('/')))
        })
    }

    fn tls(&self, files: &Files) -> Result<rustls::ClientConfig, String> {
        if files.passphrase_env.is_some() {
            return Err("The native CLI TLS profile requires an unencrypted PEM private key.".to_owned());
        }
        let invalid = || "Could not load the OpenCode TLS profile certificate, key, or CA file.".to_owned();
        let certs = CertificateDer::pem_file_iter(self.directory.join(&files.cert_file))
            .map_err(|_| invalid())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_| invalid())?;
        let key = PrivateKeyDer::from_pem_file(self.directory.join(&files.key_file)).map_err(|_| invalid())?;
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let builder = rustls::ClientConfig::builder_with_provider(provider.clone())
            .with_safe_default_protocol_versions()
            .map_err(|_| invalid())?;
        let builder = if let Some(path) = &files.ca_file {
            let mut roots = rustls::RootCertStore::empty();
            for cert in CertificateDer::pem_file_iter(self.directory.join(path)).map_err(|_| invalid())? {
                roots.add(cert.map_err(|_| invalid())?).map_err(|_| invalid())?;
            }
            if roots.is_empty() {
                return Err(invalid());
            }
            builder.with_root_certificates(roots)
        } else {
            builder.dangerous().with_custom_certificate_verifier(Arc::new(PlatformVerifier::new(provider)))
        };
        let mut config = builder.with_client_auth_cert(certs, key).map_err(|_| invalid())?;
        config.alpn_protocols = vec![b"http/1.1".to_vec()];
        Ok(config)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn binds_http_and_websockets_to_the_longest_secure_application_path() {
        let directory = opencode_util::temp::tempdir().unwrap();
        let manifest = directory.path().join("tls.json");
        std::fs::write(
            &manifest,
            r#"{"backend":{
              "https://server.example:8443/": "home",
              "https://server.example:8443/work": "work"
            }}"#,
        )
        .unwrap();
        let registry = Registry::load(manifest).unwrap();
        for (url, expected) in [
            ("https://server.example:8443/work/api/info", Some("work")),
            ("wss://server.example:8443/work/api/pty", Some("work")),
            ("https://server.example:8443/workspace/api/info", Some("home")),
            ("https://server.example/work/api/info", None),
            ("https://other.example:8443/work/api/info", None),
            ("http://server.example:8443/work/api/info", None),
        ] {
            assert_eq!(registry.binding(&Url::parse(url).unwrap()).map(|entry| entry.1.as_str()), expected);
        }
    }
}
