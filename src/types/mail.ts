export type MailProvider = 'gmail' | 'icloud' | 'netease163' | 'qq' | 'custom';

export type AuthType = 'oauth2' | 'app_password';

export type FolderRole =
  | 'inbox'
  | 'sent'
  | 'drafts'
  | 'junk'
  | 'trash'
  | 'archive'
  | 'custom';

export type MessageCategory =
  | 'primary'
  | 'transactions'
  | 'updates'
  | 'promotions';

export type CategoryFilter = 'all' | MessageCategory;

export type SyncStatus =
  | 'idle'
  | 'online'
  | 'syncing'
  | 'reconnecting'
  | 'auth_error'
  | 'offline';

export interface AccountSummary {
  id: string;
  displayName: string;
  email: string;
  provider: MailProvider;
  authType: AuthType;
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
  proxyUrl: string | null;
  autoAppendSent: boolean;
  signature: string;
  colorHex: string;
  syncStatus: SyncStatus;
  lastSyncAt: number | null;
  unreadCount: number;
  statusDetail?: string | null;
}

export interface FolderSummary {
  id: string;
  accountId: string;
  remoteName: string;
  displayName: string;
  role: FolderRole;
  unreadCount: number;
}

export interface EmailParticipant {
  name: string | null;
  email: string;
}

export interface AttachmentMeta {
  id: string;
  messageId: string;
  accountId: string;
  partId: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  contentId: string | null;
  isInline: boolean;
  isCached: boolean;
}

export interface MessageSummary {
  id: string;
  accountId: string;
  folderRole: FolderRole;
  uid: number;
  messageId: string | null;
  threadId: string | null;
  category: MessageCategory;
  senderName: string | null;
  senderEmail: string;
  recipients: EmailParticipant[];
  subject: string;
  snippet: string;
  receivedAt: number;
  isUnread: boolean;
  isFlagged: boolean;
  hasAttachments: boolean;
}

export interface MessageDetail extends MessageSummary {
  bodyText: string;
  bodyHtml: string;
  attachments: AttachmentMeta[];
}

export interface MessageListQuery {
  accountId: string | null; // null => 所有收件箱/全局视图
  folderRole: FolderRole;
  category: CategoryFilter;
  unreadOnly: boolean;
  flaggedOnly: boolean;
  limit: number;
  offset: number;
}

export interface MarkAllReadInput {
  accountId: string | null;
  folderRole: FolderRole;
  category: CategoryFilter;
  flaggedOnly: boolean;
}

export interface BulkDeleteMessagesInput {
  ids: string[];
  permanent: boolean;
}

export interface PagedMessages {
  items: MessageSummary[];
  total: number;
  categoryCounts: Record<MessageCategory, number>;
  hasMore: boolean;
}

export interface AppPasswordAccountInput {
  displayName: string;
  email: string;
  provider: MailProvider;
  password: string;
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
  proxyUrl: string | null;
  autoAppendSent: boolean;
  signature: string;
  colorHex: string;
}

export interface UpdateAccountInput {
  accountId: string;
  displayName: string;
  email: string;
  provider: MailProvider;
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
  proxyUrl: string | null;
  autoAppendSent: boolean;
  signature: string;
  colorHex: string;
  password?: string | null;
}

export interface ComposeAttachmentInput {
  filename: string;
  mimeType: string;
  path: string;
  sizeBytes: number;
}

export interface SendEmailInput {
  accountId: string;
  to: string[];
  cc: string[];
  subject: string;
  bodyHtml: string;
  attachments: ComposeAttachmentInput[];
  inReplyTo?: string | null;
}

export interface HealthReport {
  accountId: string;
  ok: boolean;
  imapOk: boolean;
  smtpOk: boolean;
  imapLatencyMs: number | null;
  smtpLatencyMs: number | null;
  imapIdSent: boolean;
  foldersDetected: string[];
  errorMessage: string | null;
}

export interface OutboxItem {
  id: string;
  accountId: string;
  to: string[];
  subject: string;
  status: 'pending' | 'sending' | 'failed' | 'sent';
  retryCount: number;
  lastError: string | null;
  createdAt: number;
}

export type AiProviderId =
  | 'deepseek'
  | 'kimi'
  | 'glm'
  | 'minimax'
  | 'qwen'
  | 'openai_custom';

export interface AiProviderConfig {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  proxyUrl: string | null;
  apiKeyConfigured: boolean;
  apiKeyPreview: string | null;
}

export interface SaveAiProviderInput {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  proxyUrl: string | null;
  apiKey: string | null;
  setActive: boolean;
}

export interface AiTestResult {
  ok: boolean;
  latencyMs: number;
  model: string;
  replyPreview: string;
}

export type AiDigestRange = 'today' | 'week' | 'recent';

export interface AiDigestInput {
  range: AiDigestRange;
  accountId: string | null;
  providerId: string | null;
  useAi: boolean;
  applyReclassify: boolean;
  taskId?: string | null;
}

export interface AiDigestHighlight {
  messageId: string;
  sender: string;
  subject: string;
  category: MessageCategory;
  receivedAt: number;
}

export interface AiDigestActionItem {
  messageId: string | null;
  title: string;
  detail: string;
}

export interface AiDigestCategoryCard {
  category: MessageCategory;
  label: string;
  count: number;
  unreadCount: number;
  senderCount: number;
  topSenders: string[];
  summary: string;
  highlights: AiDigestHighlight[];
}

export interface AiDigestReport {
  rangeLabel: string;
  totalCount: number;
  unreadCount: number;
  senderCount: number;
  generatedAt: number;
  usedAi: boolean;
  providerName: string | null;
  model: string | null;
  overview: string;
  actionItems: AiDigestActionItem[];
  categories: AiDigestCategoryCard[];
  reclassifiedCount: number;
  aiError: string | null;
}

export interface SavedAiDigest {
  id: string;
  range: AiDigestRange;
  rangeLabel: string;
  accountId: string | null;
  accountLabel: string;
  providerName: string | null;
  model: string | null;
  totalCount: number;
  unreadCount: number;
  usedAi: boolean;
  report: AiDigestReport;
  createdAt: number;
}

export interface AiDigestJobState {
  taskId: string;
  range: AiDigestRange;
  accountId: string | null;
  accountLabel: string;
  providerId: string | null;
  providerName: string;
  model: string | null;
  applyReclassify: boolean;
  totalCount: number;
  startedAt: number;
}

export type AiComposeTone = 'formal' | 'concise' | 'friendly' | 'english' | 'polish';

export interface AiComposeInput {
  providerId: string | null;
  prompt: string;
  tone: AiComposeTone;
  currentSubject: string | null;
  currentBody: string | null;
  replyToId: string | null;
  recipientHint: string | null;
}

export interface AiComposeDraft {
  subject: string;
  body: string;
  providerName: string;
  model: string;
}

export type AiTranslateTargetLang = 'zh-CN' | 'en' | 'ja' | 'ko';

export type TranslateEngine = 'direct' | 'ai';

export interface DirectTranslateInput {
  messageId: string;
  targetLang: AiTranslateTargetLang;
}

export interface AiTranslateInput {
  messageId: string;
  targetLang: AiTranslateTargetLang;
  providerId: string | null;
}

export interface AiTranslateResult {
  messageId: string;
  targetLang: string;
  translatedSubject: string;
  translatedBody: string;
  providerName: string;
  model: string;
}

export interface SavedContact {
  email: string;
  displayName: string;
  useCount: number;
  lastUsedAt: number;
}

export interface RemoteSyncConfig {
  enabled: boolean;
  serverUrl: string;
  remoteDir: string;
  username: string;
  proxyUrl: string | null;
  autoPullOnStartup: boolean;
  passwordConfigured: boolean;
  passphraseConfigured: boolean;
  lastSyncAt: number | null;
  lastSyncStatus: string | null;
}

export interface SaveRemoteSyncInput {
  enabled: boolean;
  serverUrl: string;
  remoteDir: string;
  username: string;
  password: string | null;
  passphrase: string | null;
  proxyUrl: string | null;
  autoPullOnStartup: boolean;
}

export interface RemoteSyncTestResult {
  ok: boolean;
  latencyMs: number;
  remoteFileUrl: string;
  remoteSnapshotExists: boolean;
  message: string;
}

export interface RemoteSyncActionResult {
  ok: boolean;
  direction: 'push' | 'pull' | string;
  syncedAt: number;
  accountsCount: number;
  aiProvidersCount: number;
  contactsCount: number;
  digestsCount: number;
  message: string;
}

export interface AppSettings {
  theme: 'system' | 'light' | 'dark';
  sidebarWidth: number;
  listWidth: number;
  minimizeToTrayOnClose: boolean;
  previewWin11Controls: boolean;
  demoMode: boolean;
  gmailClientIdConfigured: boolean;
  gmailClientIdPreview: string | null;
  vaultPinConfigured: boolean;
  autoLoadRemoteImages: boolean;
  defaultSendAccountId: string | null;
  activeAiProviderId: string | null;
  aiProviders: AiProviderConfig[];
  categoryOrder: MessageCategory[];
  remoteSync: RemoteSyncConfig;
}

export interface ProviderPreset {
  provider: MailProvider;
  label: string;
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
  authType: AuthType;
  autoAppendSent: boolean;
  recommendProxy: boolean;
  note: string;
}

export interface NewMessagesEventPayload {
  accountId: string;
  folderRole: FolderRole;
  addedCount: number;
}

export interface AuthStatusEventPayload {
  accountId: string;
  syncStatus: SyncStatus;
  detail: string | null;
}

export interface OutboxDeliveryEventPayload {
  outboxId: string;
  accountId: string;
  status: 'pending' | 'sending' | 'failed' | 'sent';
  retryCount: number;
  error: string | null;
}

export type MigrationConflictStrategy = 'skip' | 'overwrite';

export interface AccountMigrationExportInput {
  accountIds: string[];
  passphrase: string;
  pin?: string | null;
}

export interface AccountMigrationExportResult {
  fileName: string;
  content: string;
  exportedAt: number;
  accountsCount: number;
  includesGmailOAuthClient: boolean;
  missingSecretEmails: string[];
  message: string;
}

export interface AccountMigrationPreviewInput {
  content: string;
  passphrase: string;
}

export interface MigrationPreviewAccount {
  id: string;
  displayName: string;
  email: string;
  provider: MailProvider | string;
  authType: AuthType | string;
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
  colorHex: string;
  hasSecret: boolean;
  alreadyExists: boolean;
}

export interface AccountMigrationPreview {
  schemaVersion: number;
  exportedAt: number;
  accounts: MigrationPreviewAccount[];
  hasGmailOAuthClient: boolean;
  defaultSendAccountEmail: string | null;
}

export interface AccountMigrationImportInput {
  content: string;
  passphrase: string;
  selectedEmails: string[];
  conflictStrategy: MigrationConflictStrategy;
}

export interface AccountMigrationImportItemResult {
  email: string;
  displayName: string;
  action: 'imported' | 'updated' | 'skipped' | string;
  hasSecret: boolean;
  note: string | null;
}

export interface AccountMigrationImportResult {
  ok: boolean;
  importedCount: number;
  updatedCount: number;
  skippedCount: number;
  gmailOAuthClientImported: boolean;
  items: AccountMigrationImportItemResult[];
  message: string;
}
