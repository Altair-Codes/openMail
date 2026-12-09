use chacha20poly1305::{
    aead::{Aead, KeyInit},
    ChaCha20Poly1305, Nonce,
};
use hkdf::Hkdf;
use rand::RngCore;
use sha2::Sha256;
use std::path::Path;
use zeroize::{Zeroize, ZeroizeOnDrop, Zeroizing};

use crate::error::{AppError, AppResult};
use crate::security::vault::MasterKey;

const MAGIC_HEADER: &[u8; 6] = b"MMENC1";

#[derive(Clone, Zeroize, ZeroizeOnDrop)]
pub struct FileCrypto {
    subkey: [u8; 32],
}

impl FileCrypto {
    pub fn derive_from_master(master: &MasterKey) -> AppResult<Self> {
        let hk = Hkdf::<Sha256>::new(Some(b"openmail-salt-v1"), &master.0);
        let mut subkey = [0u8; 32];
        hk.expand(b"openmail-file-cache-v1", &mut subkey)
            .map_err(|e| AppError::Crypto(format!("HKDF 派生失败: {e}")))?;
        Ok(Self { subkey })
    }

    pub fn encrypt_bytes(&self, plaintext: &[u8]) -> AppResult<Vec<u8>> {
        let cipher = ChaCha20Poly1305::new_from_slice(&self.subkey)
            .map_err(|e| AppError::Crypto(e.to_string()))?;
        let mut nonce_bytes = [0u8; 12];
        rand::rngs::OsRng.fill_bytes(&mut nonce_bytes);
        let nonce = Nonce::from_slice(&nonce_bytes);
        let ciphertext = cipher
            .encrypt(nonce, plaintext)
            .map_err(|e| AppError::Crypto(format!("AEAD 加密失败: {e}")))?;

        let mut out = Vec::with_capacity(MAGIC_HEADER.len() + 12 + ciphertext.len());
        out.extend_from_slice(MAGIC_HEADER);
        out.extend_from_slice(&nonce_bytes);
        out.extend_from_slice(&ciphertext);
        Ok(out)
    }

    pub fn decrypt_bytes(&self, blob: &[u8]) -> AppResult<Zeroizing<Vec<u8>>> {
        if blob.len() < MAGIC_HEADER.len() + 12 + 16 {
            return Err(AppError::Crypto("加密文件长度无效".to_string()));
        }
        if &blob[..6] != MAGIC_HEADER {
            return Err(AppError::Crypto("加密文件头标识不匹配".to_string()));
        }
        let nonce = Nonce::from_slice(&blob[6..18]);
        let cipher = ChaCha20Poly1305::new_from_slice(&self.subkey)
            .map_err(|e| AppError::Crypto(e.to_string()))?;
        let plain = cipher
            .decrypt(nonce, &blob[18..])
            .map_err(|e| AppError::Crypto(format!("AEAD 解密或完整性校验失败: {e}")))?;
        Ok(Zeroizing::new(plain))
    }

    pub fn write_encrypted_file(&self, path: &Path, plaintext: &[u8]) -> AppResult<()> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let encrypted = self.encrypt_bytes(plaintext)?;
        std::fs::write(path, encrypted)?;
        Ok(())
    }

    pub fn read_decrypted_file(&self, path: &Path) -> AppResult<Zeroizing<Vec<u8>>> {
        let blob = std::fs::read(path)?;
        self.decrypt_bytes(&blob)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_and_tamper_detection() {
        let master = MasterKey([42u8; 32]);
        let crypto = FileCrypto::derive_from_master(&master).unwrap();
        let secret_html = b"<html><body>Confidential invoice 1280 CNY</body></html>";

        let enc = crypto.encrypt_bytes(secret_html).unwrap();
        assert_eq!(&enc[..6], MAGIC_HEADER);
        assert!(!enc.windows(12).any(|w| w == b"Confidential"));

        let dec = crypto.decrypt_bytes(&enc).unwrap();
        assert_eq!(dec.as_slice(), secret_html);

        // Tamper one byte in ciphertext
        let mut tampered = enc.clone();
        let last = tampered.len() - 1;
        tampered[last] ^= 0xff;
        assert!(crypto.decrypt_bytes(&tampered).is_err());
    }
}
