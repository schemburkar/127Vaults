#[test]
fn a_preinstalled_classical_provider_cannot_weaken_the_required_pq_policy() {
    assert!(
        rustls::crypto::aws_lc_rs::default_provider()
            .install_default()
            .is_ok()
    );
    let error = vaults_transport::http_builder().expect_err("must fail closed");
    assert!(error.contains("incompatible TLS provider"));
}
