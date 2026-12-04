//! Standard `WebAuthn` ML-DSA-65 software credentials, separate from device keys.
//! These portable seeds are stored only inside authenticated vault item bodies.
use crate::{ecf1::Error, pqc};
use ml_dsa::{MlDsa65, SigningKey};
use zeroize::Zeroizing;

/// Generates a fresh portable passkey seed; never exports a device/root handle.
/// # Errors
/// Stops when operating-system entropy is unavailable.
pub fn generate_seed() -> Result<Zeroizing<Vec<u8>>, Error> {
    let mut seed = Zeroizing::new(vec![0; 32]);
    getrandom::fill(&mut seed).map_err(|_| Error::AuthenticationFailed)?;
    Ok(seed)
}

/// Derives the standard ML-DSA-65 public key from a portable passkey seed.
/// # Errors
/// Rejects an invalid seed before deriving any key.
pub fn public_key(seed: &[u8]) -> Result<Vec<u8>, Error> {
    let seed = Zeroizing::new(<[u8; 32]>::try_from(seed).map_err(|_| Error::InvalidInput)?);
    Ok(pqc::public_key(&seed))
}

/// Signs `authenticatorData || SHA-256(clientDataJSON)`, per `WebAuthn`.
/// This deliberately does not use 127Vaults' device-signature purpose framing.
/// # Errors
/// Rejects invalid shape, counter/flags, seed or entropy failure.
pub fn sign(seed: &[u8], authenticator_data: &[u8], client_hash: &[u8]) -> Result<Vec<u8>, Error> {
    if seed.len() != 32
        || authenticator_data.len() != 37
        || client_hash.len() != 32
        || !matches!(authenticator_data[32], 0x0d | 0x1d)
        || authenticator_data[33..] != [0; 4]
    {
        return Err(Error::InvalidInput);
    }
    let seed = Zeroizing::new(ml_dsa::Seed::from(
        <[u8; 32]>::try_from(seed).map_err(|_| Error::InvalidInput)?,
    ));
    let key = SigningKey::<MlDsa65>::from_seed(&seed);
    let mut message = Vec::with_capacity(69);
    message.extend_from_slice(authenticator_data);
    message.extend_from_slice(client_hash);
    let signature = key
        .expanded_key()
        .sign_randomized(&message, &[], &mut getrandom::SysRng)
        .map_err(|_| Error::AuthenticationFailed)?;
    Ok(signature.encode().to_vec())
}

#[cfg(test)]
mod tests {
    use super::*;
    use ml_dsa::{Signature, Verifier, VerifyingKey};

    #[test]
    fn standard_passkey_signature_is_bound_to_authenticator_and_client_data() {
        let seed = generate_seed().unwrap();
        let public = public_key(&seed).unwrap();
        let mut auth = [0; 37];
        getrandom::fill(&mut auth[..32]).unwrap();
        auth[32] = 0x0d;
        let mut hash = [0; 32];
        getrandom::fill(&mut hash).unwrap();
        let signature = sign(&seed, &auth, &hash).unwrap();
        let key = VerifyingKey::<MlDsa65>::decode(&public.as_slice().try_into().unwrap());
        let signature = Signature::<MlDsa65>::try_from(signature.as_slice()).unwrap();
        let mut message = auth.to_vec();
        message.extend_from_slice(&hash);
        key.verify(&message, &signature).unwrap();
        message[0] ^= 1;
        assert!(key.verify(&message, &signature).is_err());
        auth[32] = 0;
        assert!(sign(&seed, &auth, &hash).is_err());
        assert!(sign(&seed[..31], &[0; 37], &hash).is_err());
    }
}
