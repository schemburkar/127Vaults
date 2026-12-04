#[cfg(feature = "classical-tls")]
#[test]
fn compiling_compatibility_does_not_change_the_default_entry_point() {
    let _compatibility = vaults_transport::compatibility_http_builder()
        .expect("explicit compatibility provider")
        .build()
        .expect("compatibility client");
    assert!(vaults_transport::http_builder().is_err());
}
