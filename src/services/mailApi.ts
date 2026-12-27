import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type {
  AccountMigrationExportInput,
  AccountMigrationExportResult,
  AccountMigrationImportInput,
  AccountMigrationImportItemResult,
  AccountMigrationImportResult,
  AccountMigrationPreview,
  AccountMigrationPreviewInput,
  AccountSummary,
  AiComposeDraft,
  AiComposeInput,
  AiDigestInput,
  AiDigestReport,
  AiTestResult,
  AiTranslateInput,
  AiTranslateResult,
  AppPasswordAccountInput,
  AppSettings,
  AuthStatusEventPayload,
  BulkDeleteMessagesInput,
  DirectTranslateInput,
  FolderRole,
  FolderSummary,
  HealthReport,
  MarkAllReadInput,
  MessageCategory,
  MessageDetail,
  MessageListQuery,
  MessageSummary,
  NewMessagesEventPayload,
  OutboxDeliveryEventPayload,
  OutboxItem,
  PagedMessages,
  RemoteSyncActionResult,
  RemoteSyncConfig,
  RemoteSyncTestResult,
  SavedAiDigest,
  SavedContact,
  SaveAiProviderInput,
  SaveRemoteSyncInput,
  SendEmailInput,
  UpdateAccountInput,
} from '../types/mail';
import {
  createDemoAccounts,
  createDemoFolders,
  createDemoMessages,
} from '../data/demoSeed';

export function isTauriEnvironment(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

const SETTINGS_STORAGE_KEY = 'openmail.settings.v1';
const DEMO_ORDER_STORAGE_KEY = 'openmail.demoOrder.v1';

const DEFAULT_CATEGORY_ORDER: MessageCategory[] = [
  'primary',
  'transactions',
  'updates',
  'promotions',
];

export const DEFAULT_REMOTE_SYNC_CONFIG: RemoteSyncConfig = {
  enabled: false,
  serverUrl: '',
  remoteDir: '/openmail-sync',
  username: '',
  proxyUrl: null,
  autoPullOnStartup: false,
  passwordConfigured: false,
  passphraseConfigured: false,
  lastSyncAt: null,
  lastSyncStatus: null,
};

const DEFAULT_SETTINGS: AppSettings = {
  theme: 'system',
  sidebarWidth: 268,
  listWidth: 376,
  minimizeToTrayOnClose: true,
  previewWin11Controls: false,
  demoMode: false,
  gmailClientIdConfigured: false,
  gmailClientIdPreview: null,
  vaultPinConfigured: false,
  autoLoadRemoteImages: false,
  defaultSendAccountId: null,
  activeAiProviderId: null,
  aiProviders: [],
  categoryOrder: [...DEFAULT_CATEGORY_ORDER],
  remoteSync: { ...DEFAULT_REMOTE_SYNC_CONFIG },
};

// In-memory Sandbox state (only populated when demoMode is explicitly enabled)
class DemoSandbox {
  accounts: AccountSummary[];
  folders: FolderSummary[];
  messages: MessageDetail[];
  outbox: OutboxItem[];
  contacts: SavedContact[] = [];
  vaultPin: string | null = null;
  accountPasswords: Map<string, string> = new Map();

  constructor(populated: boolean) {
    if (populated) {
      this.accounts = createDemoAccounts();
      this.folders = createDemoFolders(this.accounts);
      this.messages = createDemoMessages();
      this.outbox = [];
      this.seedPasswords();
    } else {
      this.accounts = [];
      this.folders = [];
      this.messages = [];
      this.outbox = [];
    }
  }

  private seedPasswords() {
    this.accountPasswords.clear();
    for (const acc of this.accounts) {
      if (acc.authType === 'app_password') {
        this.accountPasswords.set(
          acc.id,
          acc.provider === 'gmail' ? 'demoabcd1234efgh' : 'demo-auth-code-9988',
        );
      }
    }
  }

  reset(populated = true) {
    this.vaultPin = null;
    this.contacts = [];
    if (populated) {
      this.accounts = createDemoAccounts();
      this.folders = createDemoFolders(this.accounts);
      this.messages = createDemoMessages();
      this.outbox = [];
      this.seedPasswords();
    } else {
      this.accounts = [];
      this.folders = [];
      this.messages = [];
      this.outbox = [];
      this.accountPasswords.clear();
    }
  }

  recalcUnread() {
    for (const acc of this.accounts) {
      acc.unreadCount = this.messages.filter(
        (m) => m.accountId === acc.id && m.folderRole === 'inbox' && m.isUnread,
      ).length;
    }
    for (const folder of this.folders) {
      folder.unreadCount = this.messages.filter(
        (m) =>
          m.accountId === folder.accountId &&
          m.folderRole === folder.role &&
          m.isUnread,
      ).length;
    }
  }
}

function applyStoredDemoOrder(accounts: AccountSummary[]): AccountSummary[] {
  try {
    const raw = localStorage.getItem(DEMO_ORDER_STORAGE_KEY);
    if (!raw) return accounts;
    const order = JSON.parse(raw) as string[];
    const rank = new Map(order.map((id, idx) => [id, idx]));
    return [...accounts].sort(
      (a, b) => (rank.get(a.id) ?? 999) - (rank.get(b.id) ?? 999),
    );
  } catch {
    return accounts;
  }
}

export function saveStoredDemoOrder(order: string[]): void {
  try {
    localStorage.setItem(DEMO_ORDER_STORAGE_KEY, JSON.stringify(order));
  } catch {
    // ignore
  }
}
const demoSandbox = new DemoSandbox(true);
const emptyBrowserSandbox = new DemoSandbox(false);

function pickSandbox(demoMode: boolean): DemoSandbox | null {
  if (demoMode) return demoSandbox;
  if (!isTauriEnvironment()) return emptyBrowserSandbox;
  return null;
}

export function loadLocalSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) {
      return {
        ...DEFAULT_SETTINGS,
        categoryOrder: [...DEFAULT_CATEGORY_ORDER],
        remoteSync: { ...DEFAULT_REMOTE_SYNC_CONFIG },
      };
    }
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    const catOrder =
      Array.isArray(parsed.categoryOrder) && parsed.categoryOrder.length === 4
        ? parsed.categoryOrder
        : [...DEFAULT_CATEGORY_ORDER];
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      categoryOrder: catOrder,
      remoteSync: {
        ...DEFAULT_REMOTE_SYNC_CONFIG,
        ...(parsed.remoteSync ?? {}),
      },
    };
  } catch {
    return {
      ...DEFAULT_SETTINGS,
      categoryOrder: [...DEFAULT_CATEGORY_ORDER],
      remoteSync: { ...DEFAULT_REMOTE_SYNC_CONFIG },
    };
  }
}

export function saveLocalSettings(patch: Partial<AppSettings>): AppSettings {
  const next = { ...loadLocalSettings(), ...patch };
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
  return next;
}

function toSummary(detail: MessageDetail): MessageSummary {
  const { bodyText: _bt, bodyHtml: _bh, attachments: _att, ...summary } = detail;
  return summary;
}

function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (const b of bytes) {
    bin += String.fromCharCode(b);
  }
  return btoa(bin);
}

function base64ToUtf8(b64: string): string {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

interface SandboxMigrationPayload {
  schemaVersion: number;
  exportedAt: number;
  accounts: Array<AccountSummary & { password: string | null }>;
  hasGmailOAuthClient: boolean;
  defaultSendAccountEmail: string | null;
}

function decodeSandboxMigrationEnvelope(
  rawContent: string,
  passphrase: string,
): SandboxMigrationPayload {
  if (rawContent.length > 5 * 1024 * 1024) {
    throw new Error('迁移文件体积超过 5 MB 限制');
  }
  const pass = passphrase.trim();
  if (pass.length < 6) {
    throw new Error('迁移文件加密口令至少需要 6 个字符');
  }
  const cleaned = rawContent.replace(/^\uFEFF/, '').trim();
  if (!cleaned) {
    throw new Error('迁移文件内容为空，请选择有效的 .openmail.json 文件');
  }
  let env: {
    schema?: string;
    version?: number;
    passphraseCheck?: string;
    ciphertextB64?: string;
  };
  try {
    env = JSON.parse(cleaned);
  } catch {
    throw new Error('迁移文件格式无效，不是受支持的 openMail 账号迁移文件');
  }
  if (env.schema !== 'openmail.account.migration') {
    throw new Error('迁移文件标识不匹配，请选择 openMail 导出的账号迁移文件');
  }
  if (env.version !== 1 || !env.ciphertextB64) {
    throw new Error('不支持的迁移文件版本');
  }
  if (env.passphraseCheck !== utf8ToBase64(pass)) {
    throw new Error('迁移口令错误，或迁移文件已损坏');
  }
  try {
    return JSON.parse(base64ToUtf8(env.ciphertextB64)) as SandboxMigrationPayload;
  } catch {
    throw new Error('解析解密后的迁移数据失败');
  }
}

export const mailApi = {
  async systemProxyDetect(): Promise<string | null> {
    if (!isTauriEnvironment()) return null;
    try {
      return await invoke<string | null>('system_proxy_detect');
    } catch {
      return null;
    }
  },

  async getSettings(): Promise<AppSettings> {
    const local = loadLocalSettings();
    if (!isTauriEnvironment()) return local;
    try {
      const remote = await invoke<AppSettings>('settings_get');
      saveLocalSettings(remote);
      return remote;
    } catch {
      return local;
    }
  },

  async updateSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
    const merged = saveLocalSettings(patch);
    if (!isTauriEnvironment()) return merged;
    try {
      return await invoke<AppSettings>('settings_update', { settings: merged });
    } catch {
      return merged;
    }
  },

  async saveGmailOAuthClient(clientId: string, clientSecret: string): Promise<AppSettings> {
    if (!isTauriEnvironment()) {
      return saveLocalSettings({
        gmailClientIdConfigured: clientId.trim().length > 0,
        gmailClientIdPreview: clientId.trim() ? `${clientId.slice(0, 12)}...` : null,
      });
    }
    return invoke<AppSettings>('settings_set_gmail_oauth_client', {
      clientId,
      clientSecret,
    });
  },

  async vaultPinSet(
    newPin: string,
    currentPin: string | null,
    demoMode: boolean,
  ): Promise<AppSettings> {
    const sb = pickSandbox(demoMode);
    if (sb) {
      if (sb.vaultPin !== null && sb.vaultPin !== (currentPin ?? '')) {
        throw new Error('原解锁 PIN / 密码错误');
      }
      if (!newPin.trim() || newPin.length < 4 || newPin.length > 32) {
        throw new Error('解锁 PIN / 密码长度需为 4 至 32 位');
      }
      sb.vaultPin = newPin;
      return saveLocalSettings({ vaultPinConfigured: true });
    }
    return invoke<AppSettings>('vault_pin_set', {
      newPin,
      currentPin: currentPin ?? null,
    });
  },

  async vaultPinClear(currentPin: string, demoMode: boolean): Promise<AppSettings> {
    const sb = pickSandbox(demoMode);
    if (sb) {
      if (sb.vaultPin === null) {
        throw new Error('尚未设置凭据查看安全锁');
      }
      if (sb.vaultPin !== currentPin) {
        throw new Error('解锁 PIN / 密码错误');
      }
      sb.vaultPin = null;
      return saveLocalSettings({ vaultPinConfigured: false });
    }
    return invoke<AppSettings>('vault_pin_clear', { currentPin });
  },

  async accountRevealPassword(
    accountId: string,
    pin: string,
    demoMode: boolean,
  ): Promise<string> {
    const sb = pickSandbox(demoMode);
    if (sb) {
      if (sb.vaultPin === null) {
        throw new Error('尚未设置凭据查看安全锁，请先设置 PIN 码或解锁密码');
      }
      if (sb.vaultPin !== pin) {
        throw new Error('解锁 PIN / 密码错误');
      }
      const pwd = sb.accountPasswords.get(accountId);
      if (!pwd) {
        throw new Error('当前账号未存储应用专用密码（可能使用 OAuth 2.0 授权）');
      }
      return pwd;
    }
    return invoke<string>('account_reveal_password', { accountId, pin });
  },

  async accountsList(demoMode: boolean): Promise<AccountSummary[]> {
    const sb = pickSandbox(demoMode);
    if (sb) {
      sb.accounts = applyStoredDemoOrder(sb.accounts);
      sb.recalcUnread();
      return structuredClone(sb.accounts);
    }
    return invoke<AccountSummary[]>('accounts_list');
  },

  async accountsReorder(orderedIds: string[], demoMode: boolean): Promise<void> {
    const sb = pickSandbox(demoMode);
    if (sb) {
      saveStoredDemoOrder(orderedIds);
      sb.accounts = applyStoredDemoOrder(sb.accounts);
      if (typeof BroadcastChannel !== 'undefined') {
        const ch = new BroadcastChannel('openmail-sync');
        ch.postMessage({ type: 'accounts_reordered', orderedIds });
        ch.close();
      }
      return;
    }
    return invoke<void>('accounts_reorder', { orderedIds });
  },

  async foldersList(demoMode: boolean, accountId?: string | null): Promise<FolderSummary[]> {
    const sb = pickSandbox(demoMode);
    if (sb) {
      sb.recalcUnread();
      return sb.folders.filter((f) => !accountId || f.accountId === accountId);
    }
    return invoke<FolderSummary[]>('folders_list', { accountId: accountId ?? null });
  },

  async accountAddAppPassword(
    payload: AppPasswordAccountInput,
    demoMode: boolean,
  ): Promise<AccountSummary> {
    const sb = pickSandbox(demoMode);
    if (sb) {
      const id = `acc-demo-${Date.now()}`;
      const acc: AccountSummary = {
        id,
        displayName: payload.displayName,
        email: payload.email,
        provider: payload.provider,
        authType: 'app_password',
        imapHost: payload.imapHost,
        imapPort: payload.imapPort,
        smtpHost: payload.smtpHost,
        smtpPort: payload.smtpPort,
        proxyUrl: payload.proxyUrl,
        autoAppendSent: payload.autoAppendSent,
        signature: payload.signature,
        colorHex: payload.colorHex,
        syncStatus: 'online',
        lastSyncAt: Math.floor(Date.now() / 1000),
        unreadCount: 0,
        statusDetail: 'Demo 模拟接入成功',
      };
      sb.accounts.push(acc);
      sb.accountPasswords.set(id, payload.password);
      sb.folders.push(...createDemoFolders([acc]));
      return structuredClone(acc);
    }
    return invoke<AccountSummary>('account_add_app_password', { payload });
  },

  async accountStartGmailOAuth(
    demoMode: boolean,
    proxyUrl?: string | null,
  ): Promise<AccountSummary> {
    if (!isTauriEnvironment() || demoMode) {
      throw new Error('请先在设置中关闭 Demo 沙盒并配置 Gmail OAuth2 Client ID 后发起真实授权。');
    }
    return invoke<AccountSummary>('account_start_gmail_oauth', {
      proxyUrl: proxyUrl ?? null,
    });
  },

  async accountUpdateProxy(
    accountId: string,
    proxyUrl: string | null,
    demoMode: boolean,
  ): Promise<void> {
    const sb = pickSandbox(demoMode);
    if (sb) {
      const target = sb.accounts.find((a) => a.id === accountId);
      if (target) {
        target.proxyUrl = proxyUrl;
        target.statusDetail = proxyUrl ? `代理 ${proxyUrl}` : '直连';
      }
      return;
    }
    return invoke<void>('account_update_proxy', { accountId, proxyUrl });
  },

  async accountUpdateColor(
    accountId: string,
    colorHex: string,
    demoMode: boolean,
  ): Promise<AccountSummary> {
    const sb = pickSandbox(demoMode);
    if (sb) {
      const target = sb.accounts.find((a) => a.id === accountId);
      if (!target) {
        throw new Error(`未找到账号 ${accountId}`);
      }
      target.colorHex = colorHex.trim() || target.colorHex;
      return structuredClone(target);
    }
    return invoke<AccountSummary>('account_update_color', { accountId, colorHex });
  },

  async accountUpdate(
    payload: UpdateAccountInput,
    demoMode: boolean,
  ): Promise<AccountSummary> {
    const sb = pickSandbox(demoMode);
    if (sb) {
      const target = sb.accounts.find((a) => a.id === payload.accountId);
      if (!target) {
        throw new Error(`未找到账号 ${payload.accountId}`);
      }
      const nextEmail = payload.email.trim();
      const nextImapHost = payload.imapHost.trim();
      const nextSmtpHost = payload.smtpHost.trim();
      const nextProxy = payload.proxyUrl?.trim() ? payload.proxyUrl.trim() : null;
      const passwordChanged = Boolean(payload.password && payload.password.trim().length > 0);
      const connectionChanged =
        target.email.toLowerCase() !== nextEmail.toLowerCase() ||
        target.provider !== payload.provider ||
        target.imapHost !== nextImapHost ||
        target.imapPort !== payload.imapPort ||
        target.smtpHost !== nextSmtpHost ||
        target.smtpPort !== payload.smtpPort ||
        target.proxyUrl !== nextProxy ||
        passwordChanged;

      target.displayName = payload.displayName.trim() || nextEmail.split('@')[0];
      target.email = nextEmail;
      target.provider = payload.provider;
      target.imapHost = nextImapHost;
      target.imapPort = payload.imapPort;
      target.smtpHost = nextSmtpHost;
      target.smtpPort = payload.smtpPort;
      target.proxyUrl = nextProxy;
      target.autoAppendSent = payload.autoAppendSent;
      target.signature = payload.signature;
      target.colorHex = payload.colorHex;
      if (passwordChanged) {
        target.authType = 'app_password';
        sb.accountPasswords.set(
          target.id,
          payload.provider === 'gmail'
            ? (payload.password ?? '').replace(/\s+/g, '')
            : (payload.password ?? ''),
        );
      }
      if (connectionChanged) {
        target.syncStatus = 'online';
        target.statusDetail = target.proxyUrl
          ? `IMAP IDLE 已保活 · 代理 ${target.proxyUrl}`
          : 'IMAP IDLE 已保活 · 直连';
      }
      return structuredClone(target);
    }
    return invoke<AccountSummary>('account_update', { payload });
  },

  async accountUpdateSignature(
    accountId: string,
    signature: string,
    demoMode: boolean,
  ): Promise<void> {
    const sb = pickSandbox(demoMode);
    if (sb) {
      const target = sb.accounts.find((a) => a.id === accountId);
      if (target) target.signature = signature;
      return;
    }
    return invoke<void>('account_update_signature', { accountId, signature });
  },

  async accountDelete(accountId: string, demoMode: boolean): Promise<void> {
    const sb = pickSandbox(demoMode);
    if (sb) {
      sb.accounts = sb.accounts.filter((a) => a.id !== accountId);
      sb.folders = sb.folders.filter((f) => f.accountId !== accountId);
      sb.messages = sb.messages.filter((m) => m.accountId !== accountId);
      return;
    }
    return invoke<void>('account_delete', { accountId });
  },

  async accountTestConnection(
    accountId: string,
    demoMode: boolean,
  ): Promise<HealthReport> {
    if (pickSandbox(demoMode)) {
      return {
        accountId,
        ok: true,
        imapOk: true,
        smtpOk: true,
        imapLatencyMs: 68,
        smtpLatencyMs: 84,
        imapIdSent: true,
        foldersDetected: ['INBOX', 'Sent', 'Drafts', 'Archive', 'Junk', 'Trash'],
        errorMessage: null,
      };
    }
    return invoke<HealthReport>('account_test_connection', { accountId });
  },

  async accountSyncNow(accountId: string | null, demoMode: boolean): Promise<void> {
    const sb = pickSandbox(demoMode);
    if (sb) {
      const now = Math.floor(Date.now() / 1000);
      for (const acc of sb.accounts) {
        if (!accountId || acc.id === accountId) {
          acc.lastSyncAt = now;
          acc.syncStatus = 'online';
        }
      }
      return;
    }
    return invoke<void>('account_sync_now', { accountId });
  },

  async messagesList(
    query: MessageListQuery,
    demoMode: boolean,
  ): Promise<PagedMessages> {
    const sb = pickSandbox(demoMode);
    if (sb) {
      const byScope = sb.messages.filter((m) => {
        if (query.accountId && m.accountId !== query.accountId) return false;
        if (m.folderRole !== query.folderRole) return false;
        if (query.unreadOnly && !m.isUnread) return false;
        if (query.flaggedOnly && !m.isFlagged) return false;
        return true;
      });

      const categoryCounts: Record<MessageCategory, number> = {
        primary: 0,
        transactions: 0,
        updates: 0,
        promotions: 0,
      };
      for (const m of byScope) {
        categoryCounts[m.category] += 1;
      }

      const filtered =
        query.category === 'all'
          ? byScope
          : byScope.filter((m) => m.category === query.category);

      const sorted = [...filtered].sort((a, b) => b.receivedAt - a.receivedAt);
      const slice = sorted.slice(query.offset, query.offset + query.limit);

      return {
        items: slice.map(toSummary),
        total: sorted.length,
        categoryCounts,
        hasMore: query.offset + slice.length < sorted.length,
      };
    }
    return invoke<PagedMessages>('messages_list', { query });
  },

  async messagesSearch(
    keyword: string,
    limit: number,
    demoMode: boolean,
  ): Promise<MessageSummary[]> {
    const sb = pickSandbox(demoMode);
    if (sb) {
      const q = keyword.trim().toLowerCase();
      if (!q) return [];
      return sb.messages
        .filter(
          (m) =>
            m.subject.toLowerCase().includes(q) ||
            (m.senderName ?? '').toLowerCase().includes(q) ||
            m.senderEmail.toLowerCase().includes(q) ||
            m.bodyText.toLowerCase().includes(q),
        )
        .slice(0, limit)
        .map(toSummary);
    }
    return invoke<MessageSummary[]>('messages_search', { keyword, limit });
  },

  async messageGetDetail(id: string, demoMode: boolean): Promise<MessageDetail> {
    const sb = pickSandbox(demoMode);
    if (sb) {
      const found = sb.messages.find((m) => m.id === id);
      if (!found) throw new Error('未找到邮件');
      return structuredClone(found);
    }
    return invoke<MessageDetail>('message_get_detail', { id });
  },

  async messageUpdateFlags(
    id: string,
    unread: boolean | null,
    flagged: boolean | null,
    demoMode: boolean,
  ): Promise<void> {
    const sb = pickSandbox(demoMode);
    if (sb) {
      const found = sb.messages.find((m) => m.id === id);
      if (found) {
        if (unread !== null) found.isUnread = unread;
        if (flagged !== null) found.isFlagged = flagged;
      }
      sb.recalcUnread();
      return;
    }
    return invoke<void>('message_update_flags', { id, unread, flagged });
  },

  async messagesMarkAllRead(
    input: MarkAllReadInput,
    demoMode: boolean,
  ): Promise<number> {
    const sb = pickSandbox(demoMode);
    if (sb) {
      let count = 0;
      for (const m of sb.messages) {
        if (input.accountId && m.accountId !== input.accountId) continue;
        if (m.folderRole !== input.folderRole) continue;
        if (input.category !== 'all' && m.category !== input.category) continue;
        if (input.flaggedOnly && !m.isFlagged) continue;
        if (m.isUnread) {
          m.isUnread = false;
          count += 1;
        }
      }
      if (count > 0) {
        sb.recalcUnread();
      }
      return count;
    }
    return invoke<number>('messages_mark_all_read', { input });
  },

  async messageMove(
    id: string,
    targetFolder: FolderRole,
    demoMode: boolean,
  ): Promise<void> {
    const sb = pickSandbox(demoMode);
    if (sb) {
      const found = sb.messages.find((m) => m.id === id);
      if (found) {
        found.folderRole = targetFolder;
      }
      sb.recalcUnread();
      return;
    }
    return invoke<void>('message_move', { id, targetFolder });
  },

  async messagesBulkDelete(
    input: BulkDeleteMessagesInput,
    demoMode: boolean,
  ): Promise<number> {
    const sb = pickSandbox(demoMode);
    if (sb) {
      const idSet = new Set(input.ids.map((s) => s.trim()).filter(Boolean));
      if (idSet.size === 0) return 0;

      let count = 0;
      if (input.permanent) {
        const before = sb.messages.length;
        sb.messages = sb.messages.filter((m) => !idSet.has(m.id));
        count = before - sb.messages.length;
      } else {
        for (const m of sb.messages) {
          if (idSet.has(m.id) && m.folderRole !== 'trash') {
            m.folderRole = 'trash';
            count += 1;
          }
        }
      }
      if (count > 0) {
        sb.recalcUnread();
      }
      return count;
    }
    return invoke<number>('messages_bulk_delete', { input });
  },

  async messagesEmptyTrash(
    accountId: string | null,
    demoMode: boolean,
  ): Promise<number> {
    const sb = pickSandbox(demoMode);
    if (sb) {
      const before = sb.messages.length;
      sb.messages = sb.messages.filter(
        (m) => !(m.folderRole === 'trash' && (!accountId || m.accountId === accountId)),
      );
      const count = before - sb.messages.length;
      if (count > 0) {
        sb.recalcUnread();
      }
      return count;
    }
    return invoke<number>('messages_empty_trash', { accountId });
  },

  async attachmentDownload(
    attachmentId: string,
    demoMode: boolean,
  ): Promise<string> {
    if (pickSandbox(demoMode)) {
      return `Demo 模式提示：附件 ${attachmentId} 已在真实模式下支持按需从 IMAP 下载并解密保存。`;
    }
    return invoke<string>('attachment_download', { attachmentId });
  },

  async outboxEnqueue(
    payload: SendEmailInput,
    demoMode: boolean,
  ): Promise<string> {
    const sb = pickSandbox(demoMode);
    if (sb) {
      const id = `outbox-demo-${Date.now()}`;
      const acc = sb.accounts.find((a) => a.id === payload.accountId);
      const sentMsg: MessageDetail = {
        id: `msg-sent-${Date.now()}`,
        accountId: payload.accountId,
        folderRole: 'sent',
        uid: Math.floor(Date.now() / 1000),
        messageId: `<${id}@openmail.demo>`,
        threadId: null,
        category: 'primary',
        senderName: acc?.displayName ?? 'Me',
        senderEmail: acc?.email ?? 'me@demo.local',
        recipients: payload.to.map((email) => ({ name: null, email })),
        subject: payload.subject || '(无主题)',
        snippet: payload.bodyHtml.replace(/<[^>]+>/g, '').slice(0, 120),
        bodyText: payload.bodyHtml.replace(/<[^>]+>/g, ''),
        bodyHtml: payload.bodyHtml,
        receivedAt: Math.floor(Date.now() / 1000),
        isUnread: false,
        isFlagged: false,
        hasAttachments: payload.attachments.length > 0,
        attachments: [],
      };
      sb.messages.unshift(sentMsg);
      sb.outbox.unshift({
        id,
        accountId: payload.accountId,
        to: payload.to,
        subject: payload.subject,
        status: 'sent',
        retryCount: 0,
        lastError: null,
        createdAt: Math.floor(Date.now() / 1000),
      });
      // Mirror Rust backend behavior: auto-save external recipients/cc
      const ownEmails = new Set(sb.accounts.map((a) => a.email.trim().toLowerCase()));
      const nowSec = Math.floor(Date.now() / 1000);
      for (const raw of [...payload.to, ...payload.cc]) {
        const clean = raw.trim().toLowerCase();
        if (!clean || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean) || ownEmails.has(clean)) {
          continue;
        }
        const existing = sb.contacts.find((c) => c.email.toLowerCase() === clean);
        if (existing) {
          existing.useCount += 1;
          existing.lastUsedAt = nowSec;
        } else {
          sb.contacts.unshift({
            email: clean,
            displayName: '',
            useCount: 1,
            lastUsedAt: nowSec,
          });
        }
      }
      return id;
    }
    return invoke<string>('outbox_enqueue', { payload });
  },

  async contactsList(demoMode: boolean, limit = 200): Promise<SavedContact[]> {
    const sb = pickSandbox(demoMode);
    if (sb) {
      return [...sb.contacts]
        .sort((a, b) => b.lastUsedAt - a.lastUsedAt || b.useCount - a.useCount)
        .slice(0, limit);
    }
    return invoke<SavedContact[]>('contacts_list', { limit });
  },

  async contactsDelete(email: string, demoMode: boolean): Promise<void> {
    const sb = pickSandbox(demoMode);
    if (sb) {
      const target = email.trim().toLowerCase();
      sb.contacts = sb.contacts.filter((c) => c.email.toLowerCase() !== target);
      return;
    }
    return invoke<void>('contacts_delete', { email });
  },

  async remoteSyncSave(payload: SaveRemoteSyncInput): Promise<AppSettings> {
    if (!isTauriEnvironment()) {
      const current = loadLocalSettings();
      const nextServer = payload.serverUrl.trim();
      const nextDir = payload.remoteDir.trim() || '/openmail-sync';
      if (payload.enabled && !nextServer) {
        throw new Error('启用远程同步前请填写远程服务器地址（WebDAV URL）');
      }
      const nextPass = payload.passphrase?.trim();
      if (nextPass && nextPass.length < 6) {
        throw new Error('端到端同步加密口令至少需要 6 个字符');
      }
      const passConfigured =
        Boolean(nextPass) || Boolean(current.remoteSync.passphraseConfigured);
      if (payload.enabled && !passConfigured) {
        throw new Error('启用远程同步前请设置至少 6 位的端到端加密口令');
      }
      const pwdConfigured =
        Boolean(payload.password?.trim()) ||
        Boolean(current.remoteSync.passwordConfigured);
      return saveLocalSettings({
        remoteSync: {
          enabled: payload.enabled,
          serverUrl: nextServer,
          remoteDir: nextDir,
          username: payload.username.trim(),
          proxyUrl: payload.proxyUrl?.trim() || null,
          autoPullOnStartup: payload.autoPullOnStartup,
          passwordConfigured: pwdConfigured,
          passphraseConfigured: passConfigured,
          lastSyncAt: current.remoteSync.lastSyncAt,
          lastSyncStatus: current.remoteSync.lastSyncStatus,
        },
      });
    }
    return invoke<AppSettings>('remote_sync_save', { payload });
  },

  async remoteSyncClear(): Promise<AppSettings> {
    if (!isTauriEnvironment()) {
      return saveLocalSettings({
        remoteSync: { ...DEFAULT_REMOTE_SYNC_CONFIG },
      });
    }
    return invoke<AppSettings>('remote_sync_clear');
  },

  async remoteSyncTest(payload: SaveRemoteSyncInput): Promise<RemoteSyncTestResult> {
    if (!isTauriEnvironment()) {
      const base = payload.serverUrl.trim().replace(/\/+$/, '');
      if (!/^https?:\/\//i.test(base)) {
        throw new Error('远程同步服务器仅支持 http:// 或 https:// WebDAV 地址');
      }
      const dir = payload.remoteDir.trim().replace(/^\/+|\/+$/g, '');
      const fileUrl = dir
        ? `${base}/${dir}/openmail-sync-v1.enc`
        : `${base}/openmail-sync-v1.enc`;
      return {
        ok: true,
        latencyMs: 42,
        remoteFileUrl: fileUrl,
        remoteSnapshotExists: false,
        message: '连接成功 (42ms) · 远程目录已就绪（测试环境模拟）',
      };
    }
    return invoke<RemoteSyncTestResult>('remote_sync_test', { payload });
  },

  async remoteSyncPush(): Promise<RemoteSyncActionResult> {
    if (!isTauriEnvironment()) {
      const current = loadLocalSettings();
      const now = Math.floor(Date.now() / 1000);
      const message = '已上传加密同步快照（测试环境模拟）';
      saveLocalSettings({
        remoteSync: {
          ...current.remoteSync,
          lastSyncAt: now,
          lastSyncStatus: message,
        },
      });
      return {
        ok: true,
        direction: 'push',
        syncedAt: now,
        accountsCount: 0,
        aiProvidersCount: current.aiProviders.length,
        contactsCount: demoSandbox.contacts.length,
        digestsCount: 0,
        message,
      };
    }
    return invoke<RemoteSyncActionResult>('remote_sync_push');
  },

  async remoteSyncPull(): Promise<RemoteSyncActionResult> {
    if (!isTauriEnvironment()) {
      const current = loadLocalSettings();
      const now = Math.floor(Date.now() / 1000);
      const message = '已从远程同步恢复（测试环境模拟）';
      saveLocalSettings({
        remoteSync: {
          ...current.remoteSync,
          lastSyncAt: now,
          lastSyncStatus: message,
        },
      });
      return {
        ok: true,
        direction: 'pull',
        syncedAt: now,
        accountsCount: 0,
        aiProvidersCount: current.aiProviders.length,
        contactsCount: demoSandbox.contacts.length,
        digestsCount: 0,
        message,
      };
    }
    return invoke<RemoteSyncActionResult>('remote_sync_pull');
  },

  async outboxList(demoMode: boolean): Promise<OutboxItem[]> {
    const sb = pickSandbox(demoMode);
    if (sb) {
      return structuredClone(sb.outbox);
    }
    return invoke<OutboxItem[]>('outbox_list');
  },

  async outboxRetry(id: string, demoMode: boolean): Promise<void> {
    const sb = pickSandbox(demoMode);
    if (sb) {
      const target = sb.outbox.find((item) => item.id === id);
      if (target) {
        target.status = 'sent';
        target.retryCount = 0;
        target.lastError = null;
        target.createdAt = Math.floor(Date.now() / 1000);
      }
      return;
    }
    return invoke<void>('outbox_retry', { id });
  },

  async outboxDelete(id: string, demoMode: boolean): Promise<void> {
    const sb = pickSandbox(demoMode);
    if (sb) {
      sb.outbox = sb.outbox.filter((item) => item.id !== id);
      return;
    }
    return invoke<void>('outbox_delete', { id });
  },

  async windowOpenCompose(
    mode: 'new' | 'reply' | 'replyAll' | 'forward',
    replyToId: string | null,
    accountId?: string | null,
  ): Promise<void> {
    if (!isTauriEnvironment()) {
      const url = `/compose.html?mode=${encodeURIComponent(mode)}${
        replyToId ? `&replyToId=${encodeURIComponent(replyToId)}` : ''
      }${accountId ? `&accountId=${encodeURIComponent(accountId)}` : ''}`;
      window.open(url, '_blank', 'width=820,height=660');
      return;
    }
    return invoke<void>('window_open_compose', {
      mode,
      replyToId,
      accountId: accountId ?? null,
    });
  },

  async subscribeEvents(handlers: {
    onNewMessages: (p: NewMessagesEventPayload) => void;
    onAuthStatus: (p: AuthStatusEventPayload) => void;
    onOutboxResult: (p: OutboxDeliveryEventPayload) => void;
    onAccountsReordered?: (orderedIds: string[]) => void;
  }): Promise<UnlistenFn[]> {
    if (!isTauriEnvironment()) return [];
    const u1 = await listen<NewMessagesEventPayload>('mail:new_messages', (e) =>
      handlers.onNewMessages(e.payload),
    );
    const u2 = await listen<AuthStatusEventPayload>('auth:status_changed', (e) =>
      handlers.onAuthStatus(e.payload),
    );
    const u3 = await listen<OutboxDeliveryEventPayload>(
      'outbox:delivery_result',
      (e) => handlers.onOutboxResult(e.payload),
    );
    const u4 = await listen<string[]>('mail:accounts_reordered', (e) =>
      handlers.onAccountsReordered?.(e.payload),
    );
    return [u1, u2, u3, u4];
  },

  async aiProviderSave(payload: SaveAiProviderInput): Promise<AppSettings> {
    if (!isTauriEnvironment()) {
      throw new Error('请在桌面客户端中使用 AI 功能');
    }
    return invoke<AppSettings>('ai_provider_save', { payload });
  },

  async aiProviderDeleteKey(providerId: string): Promise<AppSettings> {
    if (!isTauriEnvironment()) {
      throw new Error('请在桌面客户端中使用 AI 功能');
    }
    return invoke<AppSettings>('ai_provider_delete_key', { providerId });
  },

  async aiSetActiveProvider(providerId: string | null): Promise<AppSettings> {
    if (!isTauriEnvironment()) {
      throw new Error('请在桌面客户端中使用 AI 功能');
    }
    return invoke<AppSettings>('ai_set_active_provider', { providerId });
  },

  async aiTestConnection(payload: SaveAiProviderInput): Promise<AiTestResult> {
    if (!isTauriEnvironment()) {
      throw new Error('请在桌面客户端中使用 AI 功能');
    }
    return invoke<AiTestResult>('ai_test_connection', { payload });
  },

  async aiDigestMessages(payload: AiDigestInput): Promise<AiDigestReport> {
    if (!isTauriEnvironment()) {
      throw new Error('请在桌面客户端中使用 AI 功能');
    }
    return invoke<AiDigestReport>('ai_digest_messages', { payload });
  },

  async aiDigestCancel(taskId: string | null): Promise<number> {
    if (!isTauriEnvironment()) return 0;
    return invoke<number>('ai_digest_cancel', { taskId });
  },

  async aiDigestsList(limit = 50): Promise<SavedAiDigest[]> {
    if (!isTauriEnvironment()) return [];
    return invoke<SavedAiDigest[]>('ai_digests_list', { limit });
  },

  async aiDigestDelete(id: string): Promise<void> {
    if (!isTauriEnvironment()) return;
    return invoke<void>('ai_digest_delete', { id });
  },

  async aiComposeDraft(payload: AiComposeInput): Promise<AiComposeDraft> {
    if (!isTauriEnvironment()) {
      throw new Error('请在桌面客户端中使用 AI 功能');
    }
    return invoke<AiComposeDraft>('ai_compose_draft', { payload });
  },

  async directTranslateMessage(payload: DirectTranslateInput): Promise<AiTranslateResult> {
    if (!isTauriEnvironment()) {
      throw new Error('请在桌面客户端中使用免费直译功能');
    }
    return invoke<AiTranslateResult>('message_translate_direct', { payload });
  },

  async aiTranslateMessage(payload: AiTranslateInput): Promise<AiTranslateResult> {
    if (!isTauriEnvironment()) {
      throw new Error('请在桌面客户端中使用 AI 功能');
    }
    return invoke<AiTranslateResult>('ai_translate_message', { payload });
  },

  async accountsMigrationExport(
    payload: AccountMigrationExportInput,
    demoMode: boolean,
  ): Promise<AccountMigrationExportResult> {
    const sb = pickSandbox(demoMode);
    if (sb) {
      if (sb.vaultPin !== null && sb.vaultPin !== (payload.pin ?? '')) {
        throw new Error('解锁 PIN / 密码错误');
      }
      const pass = payload.passphrase.trim();
      if (pass.length < 6) {
        throw new Error('迁移文件加密口令至少需要 6 个字符');
      }
      const idSet = new Set(payload.accountIds.map((s) => s.trim()).filter(Boolean));
      if (idSet.size === 0) {
        throw new Error('请至少选择一个要导出的账号');
      }
      const matched = sb.accounts.filter((a) => idSet.has(a.id));
      if (matched.length === 0) {
        throw new Error('未找到可导出的邮箱账号');
      }

      const settings = loadLocalSettings();
      const missingSecretEmails: string[] = [];
      let defaultSendAccountEmail: string | null = null;
      let hasOAuth = false;

      const records = matched.map((acc) => {
        if (acc.authType === 'oauth2') hasOAuth = true;
        if (settings.defaultSendAccountId === acc.id) {
          defaultSendAccountEmail = acc.email;
        }
        const pwd = sb.accountPasswords.get(acc.id) ?? null;
        if (!pwd) missingSecretEmails.push(acc.email);
        return {
          ...acc,
          password: pwd,
        };
      });

      const exportedAt = Math.floor(Date.now() / 1000);
      const inner = JSON.stringify({
        schemaVersion: 1,
        exportedAt,
        accounts: records,
        hasGmailOAuthClient: hasOAuth && settings.gmailClientIdConfigured,
        defaultSendAccountEmail,
      });
      const encodedPayload = utf8ToBase64(inner);
      const content = JSON.stringify(
        {
          schema: 'openmail.account.migration',
          version: 1,
          kdf: 'demo-sandbox',
          passphraseCheck: utf8ToBase64(pass),
          ciphertextB64: encodedPayload,
          exportedAt,
          accountCount: records.length,
        },
        null,
        2,
      );
      const d = new Date();
      const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
      return {
        fileName: `openmail-accounts-${stamp}.openmail.json`,
        content,
        exportedAt,
        accountsCount: records.length,
        includesGmailOAuthClient: hasOAuth && settings.gmailClientIdConfigured,
        missingSecretEmails,
        message: `已加密导出 ${records.length} 个账号及授权凭据`,
      };
    }
    return invoke<AccountMigrationExportResult>('accounts_migration_export', { payload });
  },

  async accountsMigrationPreview(
    payload: AccountMigrationPreviewInput,
    demoMode: boolean,
  ): Promise<AccountMigrationPreview> {
    const sb = pickSandbox(demoMode);
    if (sb) {
      const parsed = decodeSandboxMigrationEnvelope(payload.content, payload.passphrase);
      const existing = new Set(sb.accounts.map((a) => a.email.trim().toLowerCase()));
      return {
        schemaVersion: parsed.schemaVersion,
        exportedAt: parsed.exportedAt,
        accounts: parsed.accounts.map((acc) => ({
          id: acc.id,
          displayName: acc.displayName,
          email: acc.email,
          provider: acc.provider,
          authType: acc.authType,
          imapHost: acc.imapHost,
          imapPort: acc.imapPort,
          smtpHost: acc.smtpHost,
          smtpPort: acc.smtpPort,
          colorHex: acc.colorHex,
          hasSecret: Boolean(acc.password),
          alreadyExists: existing.has(acc.email.trim().toLowerCase()),
        })),
        hasGmailOAuthClient: parsed.hasGmailOAuthClient,
        defaultSendAccountEmail: parsed.defaultSendAccountEmail,
      };
    }
    return invoke<AccountMigrationPreview>('accounts_migration_preview', { payload });
  },

  async accountsMigrationImport(
    payload: AccountMigrationImportInput,
    demoMode: boolean,
  ): Promise<AccountMigrationImportResult> {
    const sb = pickSandbox(demoMode);
    if (sb) {
      if (payload.conflictStrategy !== 'skip' && payload.conflictStrategy !== 'overwrite') {
        throw new Error('冲突处理策略仅支持 skip 或 overwrite');
      }
      const selected = new Set(
        payload.selectedEmails.map((s) => s.trim().toLowerCase()).filter(Boolean),
      );
      if (selected.size === 0) {
        throw new Error('请至少选择一个要导入的账号');
      }
      const parsed = decodeSandboxMigrationEnvelope(payload.content, payload.passphrase);
      let importedCount = 0;
      let updatedCount = 0;
      let skippedCount = 0;
      const items: AccountMigrationImportItemResult[] = [];

      for (const acc of parsed.accounts) {
        const lower = acc.email.trim().toLowerCase();
        if (!selected.has(lower)) continue;
        const existing = sb.accounts.find((item) => item.email.trim().toLowerCase() === lower);
        if (existing && payload.conflictStrategy === 'skip') {
          skippedCount += 1;
          items.push({
            email: acc.email,
            displayName: acc.displayName,
            action: 'skipped',
            hasSecret: Boolean(acc.password),
            note: '本机已存在同邮箱账号，已跳过',
          });
          continue;
        }
        const effectiveId = existing
          ? existing.id
          : sb.accounts.some((item) => item.id === acc.id)
            ? `acc-migrated-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
            : acc.id;
        const nextAcc: AccountSummary = {
          id: effectiveId,
          displayName: acc.displayName,
          email: acc.email,
          provider: acc.provider,
          authType: acc.authType,
          imapHost: acc.imapHost,
          imapPort: acc.imapPort,
          smtpHost: acc.smtpHost,
          smtpPort: acc.smtpPort,
          proxyUrl: acc.proxyUrl ?? null,
          autoAppendSent: acc.autoAppendSent ?? true,
          signature: acc.signature ?? '',
          colorHex: acc.colorHex,
          syncStatus: 'online',
          lastSyncAt: Math.floor(Date.now() / 1000),
          unreadCount: existing?.unreadCount ?? 0,
          statusDetail: '迁移导入成功',
        };
        if (existing) {
          const idx = sb.accounts.findIndex((item) => item.id === existing.id);
          if (idx >= 0) sb.accounts[idx] = nextAcc;
          updatedCount += 1;
        } else {
          sb.accounts.push(nextAcc);
          sb.folders.push(...createDemoFolders([nextAcc]));
          importedCount += 1;
        }
        if (acc.password) {
          sb.accountPasswords.set(effectiveId, acc.password);
        }
        items.push({
          email: acc.email,
          displayName: acc.displayName,
          action: existing ? 'updated' : 'imported',
          hasSecret: Boolean(acc.password),
          note: acc.password ? null : '该账号迁移包内未含凭据，请在账号设置中补充授权码',
        });
      }

      if (parsed.defaultSendAccountEmail) {
        const currentSettings = loadLocalSettings();
        if (!currentSettings.defaultSendAccountId) {
          const match = sb.accounts.find(
            (a) => a.email.toLowerCase() === parsed.defaultSendAccountEmail?.toLowerCase(),
          );
          if (match) {
            saveLocalSettings({ defaultSendAccountId: match.id });
          }
        }
      }

      return {
        ok: true,
        importedCount,
        updatedCount,
        skippedCount,
        gmailOAuthClientImported: parsed.hasGmailOAuthClient,
        items,
        message: `迁移导入完成：新增 ${importedCount} 个、覆盖更新 ${updatedCount} 个、跳过 ${skippedCount} 个账号`,
      };
    }
    return invoke<AccountMigrationImportResult>('accounts_migration_import', { payload });
  },

  resetDemoSandbox() {
    demoSandbox.reset(true);
    emptyBrowserSandbox.reset(false);
  },
};
