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
  categoryOrder: MessageCategory[];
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
