// Read-only native transport diagnostic. Never modifies trust, credentials or server state.
use std::{error::Error, io::Read, net::IpAddr, time::Duration};
fn main() -> Result<(), Box<dyn Error>> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    if args.len() != 3 || !["browser-compatible", "pq-only"].contains(&args[2].as_str()) {
        return Err("Use installation-probe PUBLIC-CA.pem https://PRIVATE-IP:PORT/ browser-compatible|pq-only".into());
    }
    let url = reqwest::Url::parse(&args[1])?;
    let ip: IpAddr = url.host_str().ok_or("IP endpoint required")?.parse()?;
    let private = match ip {
        IpAddr::V4(ip) => {
            ip.is_private()
                || ip.is_loopback()
                || (ip.octets()[0] == 100 && (64..=127).contains(&ip.octets()[1]))
        }
        IpAddr::V6(ip) => ip.is_loopback(),
    };
    if !private
        || url.scheme() != "https"
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(
            "Use an exact private HTTPS IP endpoint without credentials, query or fragment".into(),
        );
    }
    let mut ca = Vec::new();
    std::fs::File::open(&args[0])?
        .take(131_073)
        .read_to_end(&mut ca)?;
    let builder = if args[2] == "pq-only" {
        vaults_transport::pq_identity_http_builder(&ca)
    } else {
        vaults_transport::installation_http_builder(&ca)
    }?;
    let response = builder
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(3))
        .timeout(Duration::from_secs(5))
        .build()?
        .get(url.join("health/live")?)
        .send();
    match response {
        Ok(response) if response.status() == reqwest::StatusCode::OK => {
            println!(
                "PASS: pinned CA and hostname verified; TLS 1.3 with required hybrid PQ key exchange; health HTTP 200; certificate policy={}",
                args[2]
            );
            Ok(())
        }
        Ok(response) => Err(format!(
            "HTTPS authenticated, health returned HTTP {}",
            response.status().as_u16()
        )
        .into()),
        Err(error) => {
            let error = error.without_url();
            eprintln!("Native HTTPS failed: {error}");
            let mut source = error.source();
            while let Some(cause) = source {
                eprintln!("Cause: {cause}");
                source = cause.source();
            }
            Err("Native TLS check failed; trust and server state unchanged".into())
        }
    }
}
