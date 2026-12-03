//! Bounded ML-DSA-65 primitives shared by native and browser/WASM clients.
//! Seeds are private core inputs; only public keys and signatures leave the core.
use crate::ecf1::Error;
use ml_dsa::{KeyExport, Keypair, MlDsa65, Signature, SigningKey, Verifier, VerifyingKey};
use zeroize::Zeroizing;

pub const PUBLIC_KEY_LEN: usize = 1952;
pub const SIGNATURE_LEN: usize = 3309;
pub const MAX_MESSAGE_LEN: usize = 65_536;
const LABEL: &[u8] = b"127Vaults/ML-DSA-65/signature/1\0";

/// Public protocol purposes. They are labels, never secret key inputs.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u8)]
pub enum Purpose {
    DeviceAuthentication = 1,
    EnrollmentRequest = 2,
    EnrollmentApproval = 3,
    DevicePossession = 4,
    SyncOperation = 5,
    SyncCheckpoint = 6,
    CredentialRotation = 7,
    TrustTransition = 8,
}

impl TryFrom<u8> for Purpose {
    type Error = Error;
    fn try_from(value: u8) -> Result<Self, Error> {
        match value {
            1 => Ok(Self::DeviceAuthentication),
            2 => Ok(Self::EnrollmentRequest),
            3 => Ok(Self::EnrollmentApproval),
            4 => Ok(Self::DevicePossession),
            5 => Ok(Self::SyncOperation),
            6 => Ok(Self::SyncCheckpoint),
            7 => Ok(Self::CredentialRotation),
            8 => Ok(Self::TrustTransition),
            _ => Err(Error::UnsupportedFormat),
        }
    }
}

/// Frames a bounded message with its suite, version and purpose before signing.
/// # Errors
/// Rejects empty or oversized messages before allocation.
pub fn signature_bytes(purpose: Purpose, message: &[u8]) -> Result<Vec<u8>, Error> {
    if message.is_empty() || message.len() > MAX_MESSAGE_LEN {
        return Err(Error::LimitExceeded);
    }
    let mut out = Vec::with_capacity(LABEL.len() + 5 + message.len());
    out.extend_from_slice(LABEL);
    out.push(purpose as u8);
    out.extend_from_slice(
        &u32::try_from(message.len())
            .map_err(|_| Error::LimitExceeded)?
            .to_be_bytes(),
    );
    out.extend_from_slice(message);
    Ok(out)
}

pub(crate) fn public_key(seed: &[u8; 32]) -> Vec<u8> {
    let seed = Zeroizing::new(ml_dsa::Seed::from(*seed));
    SigningKey::<MlDsa65>::from_seed(&seed)
        .verifying_key()
        .to_bytes()
        .to_vec()
}

pub(crate) fn sign(seed: &[u8; 32], purpose: Purpose, message: &[u8]) -> Result<Vec<u8>, Error> {
    sign_with_rng(seed, purpose, message, &mut getrandom::SysRng)
}

fn sign_with_rng<R: getrandom::rand_core::TryCryptoRng>(
    seed: &[u8; 32],
    purpose: Purpose,
    message: &[u8],
    rng: &mut R,
) -> Result<Vec<u8>, Error> {
    let framed = signature_bytes(purpose, message)?;
    let seed = Zeroizing::new(ml_dsa::Seed::from(*seed));
    let key = SigningKey::<MlDsa65>::from_seed(&seed);
    let signature = key
        .expanded_key()
        .sign_randomized(&framed, &[], rng)
        .map_err(|_| Error::AuthenticationFailed)?;
    Ok(signature.encode().to_vec())
}

/// Verifies exactly one pinned suite, purpose and message; never falls back.
/// # Errors
/// Rejects malformed sizes/encodings and invalid signatures.
pub fn verify(
    public_key: &[u8],
    purpose: Purpose,
    message: &[u8],
    signature: &[u8],
) -> Result<(), Error> {
    if public_key.len() != PUBLIC_KEY_LEN || signature.len() != SIGNATURE_LEN {
        return Err(Error::InvalidInput);
    }
    let framed = signature_bytes(purpose, message)?;
    let encoded = public_key.try_into().map_err(|_| Error::InvalidInput)?;
    let key = VerifyingKey::<MlDsa65>::decode(encoded);
    let signature =
        Signature::<MlDsa65>::try_from(signature).map_err(|_| Error::AuthenticationFailed)?;
    key.verify(&framed, &signature)
        .map_err(|_| Error::AuthenticationFailed)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct FailedEntropy;
    impl getrandom::rand_core::TryRng for FailedEntropy {
        type Error = core::fmt::Error;
        fn try_next_u32(&mut self) -> Result<u32, Self::Error> {
            Err(core::fmt::Error)
        }
        fn try_next_u64(&mut self) -> Result<u64, Self::Error> {
            Err(core::fmt::Error)
        }
        fn try_fill_bytes(&mut self, _: &mut [u8]) -> Result<(), Self::Error> {
            Err(core::fmt::Error)
        }
    }
    impl getrandom::rand_core::TryCryptoRng for FailedEntropy {}

    #[test]
    fn signing_stops_when_system_entropy_fails() {
        let seed = Zeroizing::new(crate::random_test_bytes());
        assert!(
            sign_with_rng(
                &seed,
                Purpose::DeviceAuthentication,
                b"entropy failure fixture",
                &mut FailedEntropy
            )
            .is_err()
        );
    }

    #[test]
    fn randomized_signatures_are_bounded_and_purpose_bound() {
        let seed = Zeroizing::new(crate::random_test_bytes());
        let public = public_key(&seed);
        let message = crate::random_test_bytes();
        let first = sign(&seed, Purpose::DeviceAuthentication, &message).unwrap();
        let second = sign(&seed, Purpose::DeviceAuthentication, &message).unwrap();
        assert_ne!(first, second);
        assert_eq!(public.len(), PUBLIC_KEY_LEN);
        assert_eq!(first.len(), SIGNATURE_LEN);
        verify(&public, Purpose::DeviceAuthentication, &message, &first).unwrap();
        assert!(verify(&public, Purpose::SyncOperation, &message, &first).is_err());
        let mut altered = message;
        altered[0] ^= 1;
        assert!(verify(&public, Purpose::DeviceAuthentication, &altered, &first).is_err());
        assert!(
            verify(
                &public[..PUBLIC_KEY_LEN - 1],
                Purpose::DeviceAuthentication,
                &message,
                &first
            )
            .is_err()
        );
        assert!(
            verify(
                &public,
                Purpose::DeviceAuthentication,
                &message,
                &first[..SIGNATURE_LEN - 1]
            )
            .is_err()
        );
        assert!(signature_bytes(Purpose::SyncOperation, &[]).is_err());
        assert!(signature_bytes(Purpose::SyncOperation, &vec![0; MAX_MESSAGE_LEN + 1]).is_err());
        assert!(Purpose::try_from(0).is_err());
        assert!(Purpose::try_from(9).is_err());
    }
}
