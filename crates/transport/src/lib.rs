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
