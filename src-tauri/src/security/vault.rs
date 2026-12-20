use keyring::Entry;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Mutex;
use zeroize::{Zeroize, ZeroizeOnDrop, Zeroizing};

use crate::error::{AppError, AppResult};
use crate::security::vault_lock::VaultPinRecord;

const KEYRING_SERVICE: &str = "openmail";
const MASTER_KEY_ACCOUNT: &str = "__master_db_key__";
const GMAIL_CLIENT_ACCOUNT: &str = "__gmail_oauth_client__";
const VAULT_PIN_ACCOUNT: &str = "__vault_unlock_pin__";
const REMOTE_SYNC_ACCOUNT: &str = "__remote_sync_secret__";
const AI_KEY_PREFIX: &str = "__ai_api_key__:";

#[derive(Clone, Serialize, Deserialize, Zeroize, ZeroizeOnDrop)]
pub struct AccountSecret {
    pub password: Option<String>,
    pub access_token: Option<String>,
    pub refresh_token: Option<String>,
    pub expires_at: Option<i64>,
}

impl std::fmt::Debug for AccountSecret {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AccountSecret")
            .field("has_password", &self.password.is_some())
            .field("has_access_token", &self.access_token.is_some())
            .field("has_refresh_token", &self.refresh_token.is_some())
            .field("expires_at", &self.expires_at)
            .finish()
    }
}

#[derive(Clone, Serialize, Deserialize, Zeroize, ZeroizeOnDrop)]
pub struct GmailOAuthClientSecret {
    pub client_id: String,
    pub client_secret: Option<String>,
}

impl std::fmt::Debug for GmailOAuthClientSecret {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("GmailOAuthClientSecret")
            .field("client_id_len", &self.client_id.len())
            .field("has_client_secret", &self.client_secret.is_some())
            .finish()
    }
}

#[derive(Clone, Serialize, Deserialize, Default, Zeroize, ZeroizeOnDrop)]
pub struct RemoteSyncSecret {
    pub password: Option<String>,
    pub passphrase: Option<String>,
}

impl std::fmt::Debug for RemoteSyncSecret {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("RemoteSyncSecret")
            .field("has_password", &self.password.is_some())
            .field("has_passphrase", &self.passphrase.is_some())
            .finish()
    }
}

#[derive(Clone, Zeroize, ZeroizeOnDrop)]
pub struct MasterKey(pub [u8; 32]);

impl MasterKey {
    pub fn to_sqlcipher_pragma_hex(&self) -> Zeroizing<String> {
        Zeroizing::new(format!("x'{}'", hex::encode(self.0)))
    }
}

pub trait VaultStore: Send + Sync {
    fn credential_key_for_account(&self, account_id: &str) -> String {
        format!("{KEYRING_SERVICE}:{account_id}")
    }

    fn get_or_create_master_key(&self) -> AppResult<MasterKey>;
    fn save_account_secret(&self, account_id: &str, secret: &AccountSecret) -> AppResult<String>;
    fn load_account_secret(&self, account_id: &str) -> AppResult<AccountSecret>;
    fn delete_account_secret(&self, account_id: &str) -> AppResult<()>;
    fn save_gmail_oauth_client(&self, client: &GmailOAuthClientSecret) -> AppResult<()>;
    fn load_gmail_oauth_client(&self) -> AppResult<Option<GmailOAuthClientSecret>>;
    fn save_vault_pin(&self, record: &VaultPinRecord) -> AppResult<()>;
    fn load_vault_pin(&self) -> AppResult<Option<VaultPinRecord>>;
    fn delete_vault_pin(&self) -> AppResult<()>;
    fn save_ai_api_key(&self, provider_id: &str, api_key: &str) -> AppResult<()>;
    fn load_ai_api_key(&self, provider_id: &str) -> AppResult<Option<Zeroizing<String>>>;
    fn delete_ai_api_key(&self, provider_id: &str) -> AppResult<()>;
    fn save_remote_sync_secret(&self, secret: &RemoteSyncSecret) -> AppResult<()>;
    fn load_remote_sync_secret(&self) -> AppResult<Option<RemoteSyncSecret>>;
    fn delete_remote_sync_secret(&self) -> AppResult<()>;
}

pub struct KeyringVault;

impl KeyringVault {
    fn entry(key: &str) -> AppResult<Entry> {
        Entry::new(KEYRING_SERVICE, key).map_err(|e| AppError::Keyring(e.to_string()))
    }

    fn raw_get(&self, key: &str) -> AppResult<Option<Zeroizing<String>>> {
        let entry = Self::entry(key)?;
        match entry.get_password() {
            Ok(val) => Ok(Some(Zeroizing::new(val))),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(AppError::Keyring(e.to_string())),
        }
    }

    fn raw_set(&self, key: &str, val: &str) -> AppResult<()> {
        let entry = Self::entry(key)?;
        entry
            .set_password(val)
            .map_err(|e| AppError::Keyring(e.to_string()))
    }

    fn raw_delete(&self, key: &str) -> AppResult<()> {
        let entry = Self::entry(key)?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(AppError::Keyring(e.to_string())),
        }
    }
}

impl VaultStore for KeyringVault {
    fn get_or_create_master_key(&self) -> AppResult<MasterKey> {
        let key_name = self.credential_key_for_account(MASTER_KEY_ACCOUNT);
        if let Some(existing_hex) = self.raw_get(&key_name)? {
            let decoded = Zeroizing::new(
                hex::decode(existing_hex.trim())
                    .map_err(|e| AppError::Crypto(format!("主密钥解码失败: {e}")))?,
            );
            if decoded.len() != 32 {
                return Err(AppError::Crypto("主密钥长度异常".to_string()));
            }
            let mut arr = [0u8; 32];
            arr.copy_from_slice(&decoded);
            return Ok(MasterKey(arr));
        }

        let mut bytes = [0u8; 32];
        rand::rngs::OsRng.fill_bytes(&mut bytes);
        let hex_str = Zeroizing::new(hex::encode(bytes));
        self.raw_set(&key_name, &hex_str)?;
        Ok(MasterKey(bytes))
    }

    fn save_account_secret(&self, account_id: &str, secret: &AccountSecret) -> AppResult<String> {
        let key_name = self.credential_key_for_account(account_id);
        let json = Zeroizing::new(
            serde_json::to_string(secret).map_err(|e| AppError::Crypto(e.to_string()))?,
        );
        self.raw_set(&key_name, &json)?;
        Ok(key_name)
    }

    fn load_account_secret(&self, account_id: &str) -> AppResult<AccountSecret> {
        let key_name = self.credential_key_for_account(account_id);
        let json = self
            .raw_get(&key_name)?
            .ok_or_else(|| AppError::NotFound(format!("未找到账号凭证 {key_name}")))?;
        serde_json::from_str(&json).map_err(|e| AppError::Crypto(e.to_string()))
    }

    fn delete_account_secret(&self, account_id: &str) -> AppResult<()> {
        let key_name = self.credential_key_for_account(account_id);
        self.raw_delete(&key_name)
    }

    fn save_gmail_oauth_client(&self, client: &GmailOAuthClientSecret) -> AppResult<()> {
        let key_name = self.credential_key_for_account(GMAIL_CLIENT_ACCOUNT);
        let json = Zeroizing::new(
            serde_json::to_string(client).map_err(|e| AppError::Crypto(e.to_string()))?,
        );
        self.raw_set(&key_name, &json)
    }

    fn load_gmail_oauth_client(&self) -> AppResult<Option<GmailOAuthClientSecret>> {
        let key_name = self.credential_key_for_account(GMAIL_CLIENT_ACCOUNT);
        if let Some(json) = self.raw_get(&key_name)? {
            let parsed: GmailOAuthClientSecret =
                serde_json::from_str(&json).map_err(|e| AppError::Crypto(e.to_string()))?;
            return Ok(Some(parsed));
        }
        // Fallback to optional build-time or runtime environment variables (no hardcoded secret in repo)
        let env_id = option_env!("OPENMAIL_GMAIL_CLIENT_ID")
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .or_else(|| {
                std::env::var("OPENMAIL_GMAIL_CLIENT_ID")
                    .ok()
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
            });
        if let Some(client_id) = env_id {
            let client_secret = option_env!("OPENMAIL_GMAIL_CLIENT_SECRET")
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .or_else(|| {
                    std::env::var("OPENMAIL_GMAIL_CLIENT_SECRET")
                        .ok()
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty())
                });
            return Ok(Some(GmailOAuthClientSecret {
                client_id,
                client_secret,
            }));
        }
        Ok(None)
    }

    fn save_vault_pin(&self, record: &VaultPinRecord) -> AppResult<()> {
        let key_name = self.credential_key_for_account(VAULT_PIN_ACCOUNT);
        let json = Zeroizing::new(
            serde_json::to_string(record).map_err(|e| AppError::Crypto(e.to_string()))?,
        );
        self.raw_set(&key_name, &json)
    }

    fn load_vault_pin(&self) -> AppResult<Option<VaultPinRecord>> {
        let key_name = self.credential_key_for_account(VAULT_PIN_ACCOUNT);
        if let Some(json) = self.raw_get(&key_name)? {
            let parsed: VaultPinRecord =
                serde_json::from_str(&json).map_err(|e| AppError::Crypto(e.to_string()))?;
            return Ok(Some(parsed));
        }
        Ok(None)
    }

    fn delete_vault_pin(&self) -> AppResult<()> {
        let key_name = self.credential_key_for_account(VAULT_PIN_ACCOUNT);
        self.raw_delete(&key_name)
    }

    fn save_ai_api_key(&self, provider_id: &str, api_key: &str) -> AppResult<()> {
        let key_name = self.credential_key_for_account(&format!("{AI_KEY_PREFIX}{provider_id}"));
        self.raw_set(&key_name, api_key.trim())
    }

    fn load_ai_api_key(&self, provider_id: &str) -> AppResult<Option<Zeroizing<String>>> {
        let key_name = self.credential_key_for_account(&format!("{AI_KEY_PREFIX}{provider_id}"));
        self.raw_get(&key_name)
    }

    fn delete_ai_api_key(&self, provider_id: &str) -> AppResult<()> {
        let key_name = self.credential_key_for_account(&format!("{AI_KEY_PREFIX}{provider_id}"));
        self.raw_delete(&key_name)
    }

    fn save_remote_sync_secret(&self, secret: &RemoteSyncSecret) -> AppResult<()> {
        let key_name = self.credential_key_for_account(REMOTE_SYNC_ACCOUNT);
        let json = Zeroizing::new(
            serde_json::to_string(secret).map_err(|e| AppError::Crypto(e.to_string()))?,
        );
        self.raw_set(&key_name, &json)
    }

    fn load_remote_sync_secret(&self) -> AppResult<Option<RemoteSyncSecret>> {
        let key_name = self.credential_key_for_account(REMOTE_SYNC_ACCOUNT);
        if let Some(json) = self.raw_get(&key_name)? {
            let parsed: RemoteSyncSecret =
                serde_json::from_str(&json).map_err(|e| AppError::Crypto(e.to_string()))?;
            return Ok(Some(parsed));
        }
        Ok(None)
    }

    fn delete_remote_sync_secret(&self) -> AppResult<()> {
        let key_name = self.credential_key_for_account(REMOTE_SYNC_ACCOUNT);
        self.raw_delete(&key_name)
    }
}

/// Deterministic in-memory vault for automated unit/integration tests without touching OS Keychain
#[derive(Default)]
pub struct MemoryVault {
    map: Mutex<HashMap<String, String>>,
}

impl MemoryVault {
    pub fn new() -> Self {
        Self::default()
    }
}

impl VaultStore for MemoryVault {
    fn get_or_create_master_key(&self) -> AppResult<MasterKey> {
        let key_name = self.credential_key_for_account(MASTER_KEY_ACCOUNT);
        let mut guard = self.map.lock().map_err(|e| AppError::Internal(e.to_string()))?;
        if let Some(existing) = guard.get(&key_name) {
            let bytes = hex::decode(existing).map_err(|e| AppError::Crypto(e.to_string()))?;
            let mut arr = [0u8; 32];
            arr.copy_from_slice(&bytes);
            return Ok(MasterKey(arr));
        }
        let mut bytes = [0u8; 32];
        rand::rngs::OsRng.fill_bytes(&mut bytes);
        guard.insert(key_name, hex::encode(bytes));
        Ok(MasterKey(bytes))
    }

    fn save_account_secret(&self, account_id: &str, secret: &AccountSecret) -> AppResult<String> {
        let key_name = self.credential_key_for_account(account_id);
        let json = serde_json::to_string(secret).map_err(|e| AppError::Crypto(e.to_string()))?;
        let mut guard = self.map.lock().map_err(|e| AppError::Internal(e.to_string()))?;
        guard.insert(key_name.clone(), json);
        Ok(key_name)
    }

    fn load_account_secret(&self, account_id: &str) -> AppResult<AccountSecret> {
        let key_name = self.credential_key_for_account(account_id);
        let guard = self.map.lock().map_err(|e| AppError::Internal(e.to_string()))?;
        let raw = guard
            .get(&key_name)
            .ok_or_else(|| AppError::NotFound(format!("未找到账号凭证 {key_name}")))?;
        serde_json::from_str(raw).map_err(|e| AppError::Crypto(e.to_string()))
    }

    fn delete_account_secret(&self, account_id: &str) -> AppResult<()> {
        let key_name = self.credential_key_for_account(account_id);
        let mut guard = self.map.lock().map_err(|e| AppError::Internal(e.to_string()))?;
        guard.remove(&key_name);
        Ok(())
    }

    fn save_gmail_oauth_client(&self, client: &GmailOAuthClientSecret) -> AppResult<()> {
        let key_name = self.credential_key_for_account(GMAIL_CLIENT_ACCOUNT);
        let json = serde_json::to_string(client).map_err(|e| AppError::Crypto(e.to_string()))?;
        let mut guard = self.map.lock().map_err(|e| AppError::Internal(e.to_string()))?;
        guard.insert(key_name, json);
        Ok(())
    }

    fn load_gmail_oauth_client(&self) -> AppResult<Option<GmailOAuthClientSecret>> {
        let key_name = self.credential_key_for_account(GMAIL_CLIENT_ACCOUNT);
        let guard = self.map.lock().map_err(|e| AppError::Internal(e.to_string()))?;
        if let Some(raw) = guard.get(&key_name) {
            let parsed = serde_json::from_str(raw).map_err(|e| AppError::Crypto(e.to_string()))?;
            return Ok(Some(parsed));
        }
        Ok(None)
    }

    fn save_vault_pin(&self, record: &VaultPinRecord) -> AppResult<()> {
        let key_name = self.credential_key_for_account(VAULT_PIN_ACCOUNT);
        let json = Zeroizing::new(
            serde_json::to_string(record).map_err(|e| AppError::Crypto(e.to_string()))?,
        );
        let mut guard = self.map.lock().map_err(|e| AppError::Internal(e.to_string()))?;
        guard.insert(key_name, json.to_string());
        Ok(())
    }

    fn load_vault_pin(&self) -> AppResult<Option<VaultPinRecord>> {
        let key_name = self.credential_key_for_account(VAULT_PIN_ACCOUNT);
        let guard = self.map.lock().map_err(|e| AppError::Internal(e.to_string()))?;
        if let Some(raw) = guard.get(&key_name) {
            let parsed = serde_json::from_str(raw).map_err(|e| AppError::Crypto(e.to_string()))?;
            return Ok(Some(parsed));
        }
        Ok(None)
    }

    fn delete_vault_pin(&self) -> AppResult<()> {
        let key_name = self.credential_key_for_account(VAULT_PIN_ACCOUNT);
        let mut guard = self.map.lock().map_err(|e| AppError::Internal(e.to_string()))?;
        guard.remove(&key_name);
        Ok(())
    }

    fn save_ai_api_key(&self, provider_id: &str, api_key: &str) -> AppResult<()> {
        let key_name = self.credential_key_for_account(&format!("{AI_KEY_PREFIX}{provider_id}"));
        let mut guard = self.map.lock().map_err(|e| AppError::Internal(e.to_string()))?;
        guard.insert(key_name, api_key.trim().to_string());
        Ok(())
    }

    fn load_ai_api_key(&self, provider_id: &str) -> AppResult<Option<Zeroizing<String>>> {
        let key_name = self.credential_key_for_account(&format!("{AI_KEY_PREFIX}{provider_id}"));
        let guard = self.map.lock().map_err(|e| AppError::Internal(e.to_string()))?;
        Ok(guard.get(&key_name).map(|v| Zeroizing::new(v.clone())))
    }

    fn delete_ai_api_key(&self, provider_id: &str) -> AppResult<()> {
        let key_name = self.credential_key_for_account(&format!("{AI_KEY_PREFIX}{provider_id}"));
        let mut guard = self.map.lock().map_err(|e| AppError::Internal(e.to_string()))?;
        guard.remove(&key_name);
        Ok(())
    }

    fn save_remote_sync_secret(&self, secret: &RemoteSyncSecret) -> AppResult<()> {
        let key_name = self.credential_key_for_account(REMOTE_SYNC_ACCOUNT);
        let json = Zeroizing::new(
            serde_json::to_string(secret).map_err(|e| AppError::Crypto(e.to_string()))?,
        );
        let mut guard = self.map.lock().map_err(|e| AppError::Internal(e.to_string()))?;
        guard.insert(key_name, json.to_string());
        Ok(())
    }

    fn load_remote_sync_secret(&self) -> AppResult<Option<RemoteSyncSecret>> {
        let key_name = self.credential_key_for_account(REMOTE_SYNC_ACCOUNT);
        let guard = self.map.lock().map_err(|e| AppError::Internal(e.to_string()))?;
        if let Some(raw) = guard.get(&key_name) {
            let parsed = serde_json::from_str(raw).map_err(|e| AppError::Crypto(e.to_string()))?;
            return Ok(Some(parsed));
        }
        Ok(None)
    }

    fn delete_remote_sync_secret(&self) -> AppResult<()> {
        let key_name = self.credential_key_for_account(REMOTE_SYNC_ACCOUNT);
        let mut guard = self.map.lock().map_err(|e| AppError::Internal(e.to_string()))?;
        guard.remove(&key_name);
        Ok(())
    }
}
