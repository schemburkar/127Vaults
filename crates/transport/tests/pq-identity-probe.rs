// Invoked by the isolated loopback certificate fixture; never reaches production.
#[test]
#[ignore = "requires the synthetic loopback TLS fixture"]
fn pq_identity_probe() {
    let ca = std::fs::read(std::env::var_os("PQC_FIXTURE_CA").unwrap()).unwrap();
    let endpoint = std::env::var("PQC_FIXTURE_URL").unwrap();
    let builder = if std::env::var("PQC_FIXTURE_POLICY").as_deref() == Ok("installation") {
        vaults_transport::installation_http_builder(&ca)
    } else {
        vaults_transport::pq_identity_http_builder(&ca)
    };
    let result = builder
        .unwrap()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(5))
        .build()
        .unwrap()
        .get(endpoint)
        .send();
    if std::env::var("PQC_FIXTURE_ACCEPT").as_deref() == Ok("1") {
        assert_eq!(result.unwrap().status(), reqwest::StatusCode::OK);
    } else {
        assert!(result.is_err(), "classical identity must be rejected");
    }
}
