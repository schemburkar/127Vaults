//! Shared TLS policy for standalone installers, CLI and Desktop.
const fn native_tls_suite_allowed(suite: rustls::CipherSuite) -> bool {
    matches!(
        suite,
        rustls::CipherSuite::TLS13_AES_256_GCM_SHA384
            | rustls::CipherSuite::TLS13_CHACHA20_POLY1305_SHA256
    )
}

/// Builds a native HTTP client with required hybrid PQ TLS and 256-bit ciphers.
/// # Errors
/// Rejects an incompatible process-wide provider instead of silently downgrading.
pub fn http_builder() -> Result<reqwest::blocking::ClientBuilder, String> {
    build(false)
}

/// Private-server TLS with ML-DSA-65 identity and required hybrid key exchange.
/// Uses only the out-of-band installation CA; public roots are never added.
/// # Errors
/// Rejects oversized, malformed or empty CA bundles and unsupported TLS providers.
pub fn pq_identity_http_builder(ca_pem: &[u8]) -> Result<reqwest::blocking::ClientBuilder, String> {
    pinned_http_builder(ca_pem, true)
}

/// Pinned installation trust with hybrid PQ key exchange and supported conventional/PQ certificates.
/// This does not claim PQ certificate authentication for a conventional CA.
/// # Errors
/// Rejects malformed/oversized CA bundles or unsupported TLS configuration.
pub fn installation_http_builder(
    ca_pem: &[u8],
) -> Result<reqwest::blocking::ClientBuilder, String> {
    pinned_http_builder(ca_pem, false)
}

fn pinned_http_builder(
    ca_pem: &[u8],
    strict_identity: bool,
) -> Result<reqwest::blocking::ClientBuilder, String> {
    use rustls::pki_types::{CertificateDer, pem::PemObject};
    if ca_pem.is_empty() || ca_pem.len() > 131_072 {
        return Err("Invalid installation CA size".to_owned());
    }
    let mut roots = rustls::RootCertStore::empty();
    for certificate in CertificateDer::pem_slice_iter(ca_pem).take(9) {
        if roots.len() == 8 {
            return Err("Too many installation CA certificates".to_owned());
        }
        roots
            .add(certificate.map_err(|_| "Invalid installation CA encoding")?)
            .map_err(|_| "Invalid installation CA certificate")?;
    }
    if roots.is_empty() {
        return Err("Installation CA is missing".to_owned());
    }
    let provider = if strict_identity {
        pq_identity_provider()?
    } else {
        let mut provider = rustls::crypto::aws_lc_rs::default_provider();
        provider.kx_groups = vec![rustls::crypto::aws_lc_rs::kx_group::X25519MLKEM768];
        provider
            .cipher_suites
            .retain(|suite| native_tls_suite_allowed(suite.suite()));
        provider
    };
    let config = rustls::ClientConfig::builder_with_provider(std::sync::Arc::new(provider))
        .with_protocol_versions(&[&rustls::version::TLS13])
        .map_err(|_| "Could not configure PQ TLS")?
        .with_root_certificates(roots)
        .with_no_client_auth();
    Ok(reqwest::blocking::Client::builder()
        .https_only(true)
        .use_preconfigured_tls(config))
}

fn pq_identity_provider() -> Result<rustls::crypto::CryptoProvider, String> {
    let mut provider = rustls::crypto::aws_lc_rs::default_provider();
    provider.kx_groups = vec![rustls::crypto::aws_lc_rs::kx_group::X25519MLKEM768];
    provider
        .cipher_suites
        .retain(|suite| native_tls_suite_allowed(suite.suite()));
    let mapping = provider.signature_verification_algorithms.mapping;
    let index = mapping
        .iter()
        .position(|(scheme, _)| *scheme == rustls::SignatureScheme::ML_DSA_65)
        .ok_or("The native TLS provider lacks ML-DSA-65")?;
    // Restrict both certificate-chain signatures and TLS CertificateVerify.
    // Merely restricting the latter would still permit a classical CA chain.
    provider.signature_verification_algorithms = rustls::crypto::WebPkiSupportedAlgorithms {
        all: mapping[index].1,
        mapping: &mapping[index..=index],
    };
    Ok(provider)
}

/// Explicit compatibility entry point for deliberately configured customer builds.
/// Enabling this feature alone never changes `http_builder`'s required PQ policy.
/// # Errors
/// Rejects a missing process-wide TLS provider.
#[cfg(feature = "classical-tls")]
pub fn compatibility_http_builder() -> Result<reqwest::blocking::ClientBuilder, String> {
    build(true)
}

fn build(allow_classical: bool) -> Result<reqwest::blocking::ClientBuilder, String> {
    static PROVIDER: std::sync::Once = std::sync::Once::new();
    PROVIDER.call_once(|| {
        let mut provider = rustls::crypto::aws_lc_rs::default_provider();
        if !allow_classical {
            provider.kx_groups = vec![rustls::crypto::aws_lc_rs::kx_group::X25519MLKEM768];
            provider
                .cipher_suites
                .retain(|suite| native_tls_suite_allowed(suite.suite()));
        }
        let _ = provider.install_default();
    });
    let active = rustls::crypto::CryptoProvider::get_default()
        .ok_or("Could not initialize the native PQ TLS provider")?;
    if !allow_classical
        && (active.kx_groups.is_empty()
            || active
                .kx_groups
                .iter()
                .any(|group| group.name() != rustls::NamedGroup::X25519MLKEM768)
            || active.cipher_suites.is_empty()
            || active
                .cipher_suites
                .iter()
                .any(|suite| !native_tls_suite_allowed(suite.suite())))
    {
        return Err(
            "An incompatible TLS provider is already installed; PQ TLS is required".to_owned(),
        );
    }
    let builder = reqwest::blocking::Client::builder();
    Ok(if allow_classical {
        builder
    } else {
        builder.min_tls_version(reqwest::tls::Version::TLS_1_3)
    })
}

#[cfg(test)]
mod identity_policy_tests {
    #[test]
    fn identity_policy_requires_pq_for_both_chain_and_handshake() {
        let provider = super::pq_identity_provider().unwrap();
        let algorithms = provider.signature_verification_algorithms;
        assert_eq!(algorithms.mapping.len(), 1);
        assert_eq!(algorithms.mapping[0].0, rustls::SignatureScheme::ML_DSA_65);
        assert_eq!(algorithms.all.len(), 1);
        assert!(std::ptr::eq(algorithms.all[0], algorithms.mapping[0].1[0]));
    }

    #[test]
    fn invalid_ca_input_fails_before_a_connection_can_be_made() {
        for source in [
            Vec::new(),
            vec![b'x'; 131_073],
            b"invalid certificate".to_vec(),
        ] {
            assert!(super::pq_identity_http_builder(&source).is_err());
        }
    }
}
