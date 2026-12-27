use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AccountSummary {
    pub id: String,
    pub display_name: String,
    pub email: String,
    pub provider: String,
    pub auth_type: String,
    pub imap_host: String,
    pub imap_port: u16,
    pub smtp_host: String,
    pub smtp_port: u16,
    pub proxy_url: Option<String>,
    pub auto_append_sent: bool,
    pub signature: String,
    pub color_hex: String,
    pub sync_status: String,
    pub last_sync_at: Option<i64>,
    pub unread_count: i64,
    pub status_detail: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderSummary {
    pub id: String,
    pub account_id: String,
    pub remote_name: String,
    pub display_name: String,
    pub role: String,
    pub unread_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmailParticipant {
    pub name: Option<String>,
    pub email: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentMeta {
    pub id: String,
    pub message_id: String,
    pub account_id: String,
    pub part_id: String,
    pub filename: String,
    pub mime_type: String,
    pub size_bytes: i64,
    pub content_id: Option<String>,
    pub is_inline: bool,
    pub is_cached: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageSummary {
    pub id: String,
    pub account_id: String,
    pub folder_role: String,
    pub uid: i64,
    pub message_id: Option<String>,
    pub thread_id: Option<String>,
    pub category: String,
    pub sender_name: Option<String>,
    pub sender_email: String,
    pub recipients: Vec<EmailParticipant>,
    pub subject: String,
    pub snippet: String,
    pub received_at: i64,
    pub is_unread: bool,
    pub is_flagged: bool,
    pub has_attachments: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageDetail {
    pub id: String,
    pub account_id: String,
    pub folder_role: String,
    pub uid: i64,
    pub message_id: Option<String>,
    pub thread_id: Option<String>,
    pub category: String,
    pub sender_name: Option<String>,
    pub sender_email: String,
    pub recipients: Vec<EmailParticipant>,
    pub subject: String,
    pub snippet: String,
    pub received_at: i64,
    pub is_unread: bool,
    pub is_flagged: bool,
    pub has_attachments: bool,
    pub body_text: String,
    pub body_html: String,
    pub attachments: Vec<AttachmentMeta>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageListQuery {
    pub account_id: Option<String>,
    pub folder_role: String,
    pub category: String,
    pub unread_only: bool,
    pub flagged_only: bool,
    pub limit: usize,
    pub offset: usize,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarkAllReadInput {
    pub account_id: Option<String>,
    pub folder_role: String,
    pub category: String,
    pub flagged_only: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BulkDeleteMessagesInput {
    pub ids: Vec<String>,
    pub permanent: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PagedMessages {
    pub items: Vec<MessageSummary>,
    pub total: i64,
    pub category_counts: HashMap<String, i64>,
    pub has_more: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppPasswordAccountInput {
    pub display_name: String,
    pub email: String,
    pub provider: String,
    pub password: String,
    pub imap_host: String,
    pub imap_port: u16,
    pub smtp_host: String,
    pub smtp_port: u16,
    pub proxy_url: Option<String>,
    pub auto_append_sent: bool,
    pub signature: String,
    pub color_hex: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateAccountInput {
    pub account_id: String,
    pub display_name: String,
    pub email: String,
    pub provider: String,
    pub imap_host: String,
    pub imap_port: u16,
    pub smtp_host: String,
    pub smtp_port: u16,
    pub proxy_url: Option<String>,
    pub auto_append_sent: bool,
    pub signature: String,
    pub color_hex: String,
    pub password: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComposeAttachmentInput {
    pub filename: String,
    pub mime_type: String,
    pub path: String,
    pub size_bytes: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendEmailInput {
    pub account_id: String,
    pub to: Vec<String>,
    pub cc: Vec<String>,
    pub subject: String,
    pub body_html: String,
    pub attachments: Vec<ComposeAttachmentInput>,
    pub in_reply_to: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthReport {
    pub account_id: String,
    pub ok: bool,
    pub imap_ok: bool,
    pub smtp_ok: bool,
    pub imap_latency_ms: Option<u64>,
    pub smtp_latency_ms: Option<u64>,
    pub imap_id_sent: bool,
    pub folders_detected: Vec<String>,
    pub error_message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutboxItem {
    pub id: String,
    pub account_id: String,
    pub to: Vec<String>,
    pub subject: String,
    pub status: String,
    pub retry_count: i64,
    pub last_error: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct WindowBoundsState {
    pub width: f64,
    pub height: f64,
    pub x: Option<i32>,
    pub y: Option<i32>,
    pub is_maximized: bool,
    pub compose_width: f64,
    pub compose_height: f64,
}

impl Default for WindowBoundsState {
    fn default() -> Self {
        Self {
            width: 1240.0,
            height: 800.0,
            x: None,
            y: None,
            is_maximized: false,
            compose_width: 840.0,
            compose_height: 660.0,
        }
    }
}

pub fn default_category_order() -> Vec<String> {
    vec![
        "primary".to_string(),
        "transactions".to_string(),
        "updates".to_string(),
        "promotions".to_string(),
    ]
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct AiProviderConfig {
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub model: String,
    pub proxy_url: Option<String>,
    pub api_key_configured: bool,
    pub api_key_preview: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveAiProviderInput {
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub model: String,
    pub proxy_url: Option<String>,
    pub api_key: Option<String>,
    pub set_active: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiTestResult {
    pub ok: bool,
    pub latency_ms: u64,
    pub model: String,
    pub reply_preview: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiDigestInput {
    pub range: String,
    pub account_id: Option<String>,
    pub provider_id: Option<String>,
    pub use_ai: bool,
    pub apply_reclassify: bool,
    #[serde(default)]
    pub task_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiDigestHighlight {
    pub message_id: String,
    pub sender: String,
    pub subject: String,
    pub category: String,
    pub received_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiDigestActionItem {
    pub message_id: Option<String>,
    pub title: String,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiDigestCategoryCard {
    pub category: String,
    pub label: String,
    pub count: usize,
    pub unread_count: usize,
    pub sender_count: usize,
    pub top_senders: Vec<String>,
    pub summary: String,
    pub highlights: Vec<AiDigestHighlight>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiDigestReport {
    pub range_label: String,
    pub total_count: usize,
    pub unread_count: usize,
    pub sender_count: usize,
    pub generated_at: i64,
    pub used_ai: bool,
    pub provider_name: Option<String>,
    pub model: Option<String>,
    pub overview: String,
    pub action_items: Vec<AiDigestActionItem>,
    pub categories: Vec<AiDigestCategoryCard>,
    pub reclassified_count: usize,
    pub ai_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedAiDigest {
    pub id: String,
    pub range: String,
    pub range_label: String,
    pub account_id: Option<String>,
    pub account_label: String,
    pub provider_name: Option<String>,
    pub model: Option<String>,
    pub total_count: usize,
    pub unread_count: usize,
    pub used_ai: bool,
    pub report: AiDigestReport,
    pub created_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiComposeInput {
    pub provider_id: Option<String>,
    pub prompt: String,
    pub tone: String,
    pub current_subject: Option<String>,
    pub current_body: Option<String>,
    pub reply_to_id: Option<String>,
    pub recipient_hint: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiComposeDraft {
    pub subject: String,
    pub body: String,
    pub provider_name: String,
    pub model: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectTranslateInput {
    pub message_id: String,
    pub target_lang: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiTranslateInput {
    pub message_id: String,
    pub target_lang: String,
    pub provider_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiTranslateResult {
    pub message_id: String,
    pub target_lang: String,
    pub translated_subject: String,
    pub translated_body: String,
    pub provider_name: String,
    pub model: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedContact {
    pub email: String,
    pub display_name: String,
    pub use_count: i64,
    pub last_used_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct RemoteSyncConfig {
    pub enabled: bool,
    pub server_url: String,
    pub remote_dir: String,
    pub username: String,
    pub proxy_url: Option<String>,
    pub auto_pull_on_startup: bool,
    pub password_configured: bool,
    pub passphrase_configured: bool,
    pub last_sync_at: Option<i64>,
    pub last_sync_status: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveRemoteSyncInput {
    pub enabled: bool,
    pub server_url: String,
    pub remote_dir: String,
    pub username: String,
    pub password: Option<String>,
    pub passphrase: Option<String>,
    pub proxy_url: Option<String>,
    pub auto_pull_on_startup: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteSyncTestResult {
    pub ok: bool,
    pub latency_ms: u64,
    pub remote_file_url: String,
    pub remote_snapshot_exists: bool,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteSyncActionResult {
    pub ok: bool,
    pub direction: String,
    pub synced_at: i64,
    pub accounts_count: usize,
    pub ai_providers_count: usize,
    pub contacts_count: usize,
    pub digests_count: usize,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSettings {
    pub theme: String,
    pub sidebar_width: i32,
    pub list_width: i32,
    pub minimize_to_tray_on_close: bool,
    pub preview_win11_controls: bool,
    pub demo_mode: bool,
    pub gmail_client_id_configured: bool,
    pub gmail_client_id_preview: Option<String>,
    pub vault_pin_configured: bool,
    pub auto_load_remote_images: bool,
    pub default_send_account_id: Option<String>,
    pub active_ai_provider_id: Option<String>,
    pub ai_providers: Vec<AiProviderConfig>,
    pub category_order: Vec<String>,
    pub remote_sync: RemoteSyncConfig,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            theme: "system".to_string(),
            sidebar_width: 268,
            list_width: 376,
            minimize_to_tray_on_close: true,
            preview_win11_controls: false,
            demo_mode: false,
            gmail_client_id_configured: false,
            gmail_client_id_preview: None,
            vault_pin_configured: false,
            auto_load_remote_images: false,
            default_send_account_id: None,
            active_ai_provider_id: None,
            ai_providers: Vec::new(),
            category_order: default_category_order(),
            remote_sync: RemoteSyncConfig::default(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NewMessagesEventPayload {
    pub account_id: String,
    pub folder_role: String,
    pub added_count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthStatusEventPayload {
    pub account_id: String,
    pub sync_status: String,
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OutboxDeliveryEventPayload {
    pub outbox_id: String,
    pub account_id: String,
    pub status: String,
    pub retry_count: i64,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountMigrationExportInput {
    pub account_ids: Vec<String>,
    pub passphrase: String,
    pub pin: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountMigrationExportResult {
    pub file_name: String,
    pub content: String,
    pub exported_at: i64,
    pub accounts_count: usize,
    pub includes_gmail_oauth_client: bool,
    pub missing_secret_emails: Vec<String>,
    pub message: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountMigrationPreviewInput {
    pub content: String,
    pub passphrase: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MigrationPreviewAccount {
    pub id: String,
    pub display_name: String,
    pub email: String,
    pub provider: String,
    pub auth_type: String,
    pub imap_host: String,
    pub imap_port: u16,
    pub smtp_host: String,
    pub smtp_port: u16,
    pub color_hex: String,
    pub has_secret: bool,
    pub already_exists: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountMigrationPreview {
    pub schema_version: u8,
    pub exported_at: i64,
    pub accounts: Vec<MigrationPreviewAccount>,
    pub has_gmail_oauth_client: bool,
    pub default_send_account_email: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountMigrationImportInput {
    pub content: String,
    pub passphrase: String,
    pub selected_emails: Vec<String>,
    pub conflict_strategy: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountMigrationImportItemResult {
    pub email: String,
    pub display_name: String,
    pub action: String,
    pub has_secret: bool,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountMigrationImportResult {
    pub ok: bool,
    pub imported_count: usize,
    pub updated_count: usize,
    pub skipped_count: usize,
    pub gmail_oauth_client_imported: bool,
    pub items: Vec<AccountMigrationImportItemResult>,
    pub message: String,
}
