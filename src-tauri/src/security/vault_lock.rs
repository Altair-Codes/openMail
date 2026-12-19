use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::time::{Duration, Instant};
use zeroize::{Zeroize, ZeroizeOnDrop};

use crate::error::{AppError, AppResult};

pub const VAULT_PIN_VERSION: u8 = 1;
pub const VAULT_PIN_ITERATIONS: u32 = 120_000;
const SALT_LEN: usize = 16;
const DERIVED_LEN: usize = 32;
const SHA256_BLOCK_LEN: usize = 64;
const MAX_FAILED_ATTEMPTS: u32 = 5;
const LOCKOUT_DURATION: Duration = Duration::from_secs(60);

#[derive(Clone, Serialize, Deserialize, Zeroize, ZeroizeOnDrop)]
pub struct VaultPinRecord {
    pub version: u8,
    pub iterations: u32,
    pub salt_hex: String,
    pub hash_hex: String,
}

impl std::fmt::Debug for VaultPinRecord {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("VaultPinRecord")
            .field("version", &self.version)
            .field("iterations", &self.iterations)
            .finish()
    }
}

pub fn validate_pin_format(pin: &str) -> AppResult<&str> {
    if pin.trim().is_empty() {
        return Err(AppError::InvalidInput(
            "解锁 PIN / 密码不能为空".to_string(),
        ));
    }
    let char_count = pin.chars().count();
    if !(4..=32).contains(&char_count) {
        return Err(AppError::InvalidInput(
            "解锁 PIN / 密码长度需为 4 至 32 位".to_string(),
        ));
    }
    Ok(pin)
}

fn hmac_sha256(key: &[u8], data: &[u8]) -> [u8; 32] {
    let mut k_block = [0u8; SHA256_BLOCK_LEN];
    if key.len() > SHA256_BLOCK_LEN {
        let mut h = Sha256::new();
        h.update(key);
        let digest = h.finalize();
        k_block[..32].copy_from_slice(&digest);
    } else {
        k_block[..key.len()].copy_from_slice(key);
    }

    let mut ipad = [0x36u8; SHA256_BLOCK_LEN];
    let mut opad = [0x5cu8; SHA256_BLOCK_LEN];
    for i in 0..SHA256_BLOCK_LEN {
        ipad[i] ^= k_block[i];
        opad[i] ^= k_block[i];
    }

    let mut inner = Sha256::new();
    inner.update(ipad);
    inner.update(data);
    let inner_hash = inner.finalize();

    let mut outer = Sha256::new();
    outer.update(opad);
    outer.update(inner_hash);
    let outer_hash = outer.finalize();

    let mut out = [0u8; 32];
    out.copy_from_slice(&outer_hash);
    k_block.zeroize();
    ipad.zeroize();
    opad.zeroize();
    out
}

/// RFC 2898 / RFC 6070 PBKDF2-HMAC-SHA256 producing a single 32-byte block (dkLen = 32).
pub fn pbkdf2_hmac_sha256(password: &[u8], salt: &[u8], iterations: u32) -> [u8; DERIVED_LEN] {
    let mut first_input = Vec::with_capacity(salt.len() + 4);
    first_input.extend_from_slice(salt);
    first_input.extend_from_slice(&1u32.to_be_bytes());

    let mut u = hmac_sha256(password, &first_input);
    let mut t = u;
    for _ in 1..iterations.max(1) {
        u = hmac_sha256(password, &u);
        for (ti, ui) in t.iter_mut().zip(u.iter()) {
            *ti ^= *ui;
        }
    }
    first_input.zeroize();
    u.zeroize();
    t
}

fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

impl VaultPinRecord {
    pub fn from_pin(pin: &str) -> AppResult<Self> {
        let valid = validate_pin_format(pin)?;
        let mut salt = [0u8; SALT_LEN];
        rand::rngs::OsRng.fill_bytes(&mut salt);
        let mut derived = pbkdf2_hmac_sha256(valid.as_bytes(), &salt, VAULT_PIN_ITERATIONS);
        let record = Self {
            version: VAULT_PIN_VERSION,
            iterations: VAULT_PIN_ITERATIONS,
            salt_hex: hex::encode(salt),
            hash_hex: hex::encode(derived),
        };
        salt.zeroize();
        derived.zeroize();
        Ok(record)
    }

    pub fn verify(&self, pin: &str) -> bool {
        if self.version != VAULT_PIN_VERSION || self.iterations == 0 {
            return false;
        }
        let Ok(salt) = hex::decode(self.salt_hex.trim()) else {
            return false;
        };
        let Ok(expected) = hex::decode(self.hash_hex.trim()) else {
            return false;
        };
        if salt.is_empty() || expected.len() != DERIVED_LEN {
            return false;
        }
        let mut candidate = pbkdf2_hmac_sha256(pin.as_bytes(), &salt, self.iterations);
        let ok = ct_eq(&candidate, &expected);
        candidate.zeroize();
        ok
    }
}

/// In-memory brute-force protection for vault unlock attempts.
#[derive(Debug, Default)]
pub struct VaultLockGuard {
    failed_attempts: u32,
    locked_until: Option<Instant>,
}

impl VaultLockGuard {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn check_allowed(&mut self) -> AppResult<()> {
        if let Some(until) = self.locked_until {
            let now = Instant::now();
            if now < until {
                let remaining = (until - now).as_secs().max(1);
                return Err(AppError::InvalidInput(format!(
                    "连续输错次数过多，已临时锁定，请 {remaining} 秒后再试"
                )));
            }
            self.locked_until = None;
            self.failed_attempts = 0;
        }
        Ok(())
    }

    pub fn record_failure(&mut self) -> AppError {
        self.failed_attempts = self.failed_attempts.saturating_add(1);
        if self.failed_attempts >= MAX_FAILED_ATTEMPTS {
            self.locked_until = Some(Instant::now() + LOCKOUT_DURATION);
            AppError::InvalidInput(format!(
                "连续输错 {MAX_FAILED_ATTEMPTS} 次，安全锁已锁定 {} 秒",
                LOCKOUT_DURATION.as_secs()
            ))
        } else {
            let left = MAX_FAILED_ATTEMPTS - self.failed_attempts;
            AppError::InvalidInput(format!(
                "解锁 PIN / 密码错误（还可尝试 {left} 次）"
            ))
        }
    }

    pub fn record_success(&mut self) {
        self.failed_attempts = 0;
        self.locked_until = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pbkdf2_hmac_sha256_matches_rfc6070_vectors() {
        // RFC 7914 / standard PBKDF2-HMAC-SHA256 test vectors (password="password", salt="salt")
        let dk1 = pbkdf2_hmac_sha256(b"password", b"salt", 1);
        assert_eq!(
            hex::encode(dk1),
            "120fb6cffcf8b32c43e7225256c4f837a86548c92ccc35480805987cb70be17b"
        );

        let dk2 = pbkdf2_hmac_sha256(b"password", b"salt", 2);
        assert_eq!(
            hex::encode(dk2),
            "ae4d0c95af6b46d32d0adff928f06dd02a303f8ef3c251dfd6e2d85a95474c43"
        );
    }

    #[test]
    fn vault_pin_record_verifies_and_detects_tampering() {
        assert!(VaultPinRecord::from_pin("123").is_err());
        assert!(VaultPinRecord::from_pin("    ").is_err());
        assert!(VaultPinRecord::from_pin(&"a".repeat(33)).is_err());

        let record = VaultPinRecord::from_pin("258046").unwrap();
        assert!(record.verify("258046"));
        assert!(!record.verify("258047"));
        assert!(!record.verify(""));

        let mut tampered = record.clone();
        tampered.hash_hex = format!(
            "{}{}",
            if record.hash_hex.starts_with('0') { "1" } else { "0" },
            &record.hash_hex[1..]
        );
        assert!(!tampered.verify("258046"));
    }

    #[test]
    fn lock_guard_locks_after_five_failures_and_resets_on_success() {
        let mut guard = VaultLockGuard::new();
        for i in 1..MAX_FAILED_ATTEMPTS {
            assert!(guard.check_allowed().is_ok());
            let err = guard.record_failure().to_string();
            assert!(err.contains(&format!("{} 次", MAX_FAILED_ATTEMPTS - i)));
        }
        let lock_err = guard.record_failure().to_string();
        assert!(lock_err.contains("已锁定"));
        assert!(guard.check_allowed().is_err());

        guard.record_success();
        assert!(guard.check_allowed().is_ok());
    }
}
